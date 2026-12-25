import { z } from 'zod';
import { allergen, cuisines, deliveryFee, dishes, normalize, restaurants, stricterDiet } from './catalogue.js';
import { connectGenie } from './mcp.js';
import { DomainError } from './store.js';
import { mealPeriod, getCityWeather, rankForContext } from './context.js';

const dishNames = [...new Set([...dishes.values()].map(dish => dish.name.split(' · ')[0].toLowerCase()))]
  .sort((a, b) => b.length - a.length);
const restaurantNames = [...new Set([...restaurants.values()].map(row => normalize(row.name)))];
const keywords = /\b(paneer|pizza|biryani|dosa|idli|noodles|momos|rice|roti|dal|tofu|chicken|thali)\b/i;
const exclusion = /\b(?:no|avoid|without|exclude|allergic to|allergy to)\s+([\w, &-]+?)(?=[.!?;]|\b(?:under|within|from|for|i am|i'm|and i|please|arriv)\b|$)/gi;
const ingredient = /\b(tree nuts?|peanuts?|groundnuts?|moongfali|nuts?|milk|dairy|doodh|eggs?|anda|ande|wheat|gluten|soy(?:a)?|sesame|til|mustard|cashews?|almonds?|shellfish|fish)\b/gi;
const ingredientList = ingredient.source + '(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+(?:and|or|&)\\s+)' + ingredient.source + ')*';
const supportedAllergens = new Set([
  'peanut', 'tree nut', 'nuts', 'milk', 'egg', 'wheat', 'soy', 'sesame', 'mustard', 'shellfish', 'fish',
  ...[...dishes.values()].flatMap(dish => dish.allergens.map(allergen)),
]);
const allergyDeclarations = [
  new RegExp('\\b(?:allergic to|allerg(?:y|ies)\\s*(?:to|include|:))\\s*(' + ingredientList + ')', 'gi'),
  new RegExp('(' + ingredientList + ')\\s+(?:allerg(?:y|ies)|intolerances?)\\b', 'gi'),
];
const allergyClaims = [
  /\b(?:allergic\s+to|allerg(?:y|ies)\s*(?:to\b|include\b|is\b|are\b|:))\s*([^.!?;\n]*)/gi,
  /\b(?:i\s+have|i've\s+got|mujhe|mereko)\s+([^.!?;\n]{1,100}?)\s+(?:se\s+)?allerg(?:y|ies)\b/gi,
  /(?:^|[.!?,;]\s*)([\p{L}][\p{L} -]{0,60}?)\s+se\s+allerg(?:y|ies)\b/giu,
  /^(?!(?:i|i've|mujhe|mereko|order|add|find|please)\s)([\p{L}][\p{L} -]{0,55}?)\s+allerg(?:y|ies)[.!? ]*$/giu,
];
const correction = /^(?:i (?:mean|meant)|mera matlab(?: hai)?)\s+(.+?)[.!? ]*$/i;
const numericQuestions = {
  budget: [26, 50000, 'What budget should I use, including the ₹25 delivery fee?'],
  quantity: [1, 30, 'How many portions would you like, from 1 to 30?'],
  maxEtaMinutes: [1, 240, 'What delivery window should I use, up to 240 minutes?'],
};
const freeOf = new RegExp('(' + ingredient.source + ')\\s*[- ]free\\b', 'gi');
const numberWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const positive = /^(?:yes(?: please|, please| place it|, place it)?|confirm(?: order)?|place (?:it|the order)|go ahead|ha(?:an)?(?:,?\s+order kar do)?|हाँ(?:,?\s+ऑर्डर करो)?)[.! ]*$/i;
const negative = /^(?:no(?: thanks)?|not yet|stop|decline|nahi|nahin|नहीं)[.! ]*$/i;
const money = new Intl.NumberFormat('en-IN');
const rupees = value => '₹' + money.format(value);
const simplify = value => value.toLowerCase().replace(/[’‘]/g, "'").trim();
const quantityValue = value => /^\d+$/.test(value) ? Number(value) : numberWords.indexOf(value);
const quantityPattern = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)';
const bareReorderQuantity = new RegExp('^(?:please )?reorder\\s+' + quantityPattern + '[.!? ]*$');
const numericReplies = {
  budget: /^(?:(?:₹|rs\.?|inr)\s*)?(\d[\d,]*)(?:\s*(?:rupees?|rupay[ae]))?$/i,
  quantity: new RegExp('^' + quantityPattern + '(?:\\s+(?:portions?|servings?))?$', 'i'),
  maxEtaMinutes: /^(\d{1,3})(?:\s*(?:minutes?|mins?|minat|m))?$/i,
};
const literalName = text => dishNames.find(name => text.includes(name));
const ordersWord = /\b(order|add|buy|get me|i(?:'d| would) like|put|le aao|mangwa)\b/i;
const browsing = /\b(?:find|show|suggest|recommend|dikhao|batao)\b/i;
const alternateDish = /\b(?:something else|anything else|other options|aur kuch|kuch aur)\b/i;
const hinglishWords = /\b(?:mujhe|bina|rupaye|chahiye|t(?:ee?|i)kh[ai]|mangwa|manga|dikhao|mein|ke andar)\b/i;

function requestText(message) {
  return simplify(message)
    .replace(/\b(?:mujhe|chahiye|dikhao|batao)\b/g, ' ')
    .replace(/\bkam t(?:ee?|i)kh[ai]\b/g, 'mild')
    .replace(/\bt(?:ee?|i)kh[ai]\b/g, 'spicy')
    .replace(/\bbina\b/g, 'without')
    .replace(/\b(?:shakahari|shaakahari)\b/g, 'vegetarian')
    .replace(/\b(?:mangwa do|manga do|mangwao|order kar do|le aao)\b/g, 'order')
    .replace(/\b(\d{1,3})\s*(?:mins?|minutes?|minat)\s*(?:ke andar|mein|me)\b/g, 'within $1 minutes')
    .replace(/(?:₹\s*)?(\d[\d,]*)(?:\s*(?:rupay[ae]|rupees?|rs\.?))?\s+(ke andar|se kam|tak)\b/g,
      (_, amount, limit) => (limit === 'tak' ? 'up to ₹' : 'under ₹') + amount)
    .replace(new RegExp('(' + ingredientList + ')\\s+(?:nahi|nahin)\\b', 'gi'), 'without $1')
    .replace(new RegExp('(' + ingredientList + ')\\s+se\\s+allerg(?:y|ies)\\b', 'gi'), '$1 allergy')
    .trim();
}

const allergensIn = phrase => [...phrase.matchAll(ingredient)].map(([name]) => allergen(name));
function declaredAllergens(text) {
  const names = allergyDeclarations.flatMap(pattern => [...text.matchAll(pattern)]
    .filter(match => !/\b(?:no|not|without)\s+$/.test(text.slice(0, match.index)))
    .flatMap(([, phrase]) => allergensIn(phrase)));
  return [...new Set(names)];
}

function allergyTerms(phrase) {
  const [items] = phrase.split(/\b(?:under|within|from|please|mangwa|dikhao)\b|(?:,|\band\b)\s*(?=(?:i\b|i'm\b|i've\b|my\b|order\b|add\b|find\b|want\b))/i);
  return items.split(/,|&|\b(?:and|or|aur)\b/i)
    .map(item => normalize(item).replace(/^(?:(?:an?|the|mujhe|mereko|severe|serious|mild|food|possible)(?:\s+|$))+/, '')
      .replace(/\s+se$/, ''))
    .filter(Boolean);
}

function allergyReport(text, normalizedRequest, pending) {
  const directReply = pending ? allergyTerms(text.replace(/[.!?]+$/, '')) : [];
  const namedCorrection = pending && text.match(correction);
  const corrected = namedCorrection ? allergyTerms(namedCorrection[1]) :
    directReply.length && directReply.every(term => supportedAllergens.has(allergen(term))) ? directReply : null;
  const terms = corrected ?? allergyClaims.flatMap(pattern =>
    [...text.matchAll(pattern)]
      .filter(match => !/\b(?:no|not|without)\s+$/.test(text.slice(0, match.index)) &&
        !/^\s*(?:no|not|without)\b/.test(match[1]))
      .flatMap(match => allergyTerms(match[1])));
  const allergens = [...new Set([...declaredAllergens(normalizedRequest), ...terms.map(allergen).filter(name => supportedAllergens.has(name))])];
  const vague = /\b(?:i have|i've got|mujhe)\s+(?:(?:an?|some|food)\s+)?allerg(?:y|ies)(?:\s+hai)?(?:[.!?;,]|$)/i.test(text);
  const needsClarification = vague || terms.some(term => !supportedAllergens.has(allergen(term)));
  const resolves = corrected?.length && !needsClarification ? pending : undefined;
  return { allergens, needsClarification, resolves };
}

function numericReply(text, field) {
  const value = numericReplies[field]?.exec(text.replace(/[.!?]+$/, '').trim())?.[1];
  return value === undefined ? undefined : quantityValue(value.replaceAll(',', ''));
}

export function parseRequest(message) {
  const text = requestText(message);
  const budget = text.match(/\b(under|less than|below|up to|max(?:imum)?|budget(?: of| is)?|within)\s*(?:₹|rs\.?\s*|inr\s*)?\s*([\d,]+)(?![\d,])(?!\s*(?:min(?:ute)?s?|m\b))/i);
  const cost = budget && Number(budget[2].replaceAll(',', '')) - (/under|below|less/.test(budget[1]) ? 1 : 0);
  const time = text.match(/\b(within|in|under|by|less than|arrives in)\s*(\d{1,3})\s*(?:minutes?|mins?|m)\b/i);
  const maxEtaMinutes = time ? Number(time[2]) - (time[1] === 'under' || time[1] === 'less than' ? 1 : 0) : undefined;
  const excluded = [
    ...declaredAllergens(text),
    ...[...text.matchAll(exclusion)].flatMap(([, phrase]) => allergensIn(phrase)),
    ...[...text.matchAll(freeOf)].map(([, name]) => allergen(name)),
  ];
  const diet = /\bjain\b/.test(text) ? 'jain' :
    /\b(eggetarian|egg vegetarian)\b/.test(text) ? 'eggetarian' :
      /\bnon[ -]?veg(?:etarian)?\b/.test(text) ? 'nonveg' :
        /\b(veg(?:etarian)?|vegan)\b/.test(text) ? 'veg' : undefined;
  if (/\bvegan\b/.test(text)) excluded.push('milk', 'egg');
  const cuisine = cuisines.find(name => text.includes(name.toLowerCase())) ??
    (/\bchinese\b/.test(text) && cuisines.includes('Indo-Chinese') ? 'Indo-Chinese' :
      /\bdessert[s]?\b/.test(text) && cuisines.includes('Desserts') ? 'Desserts' : undefined);
  const namedPlace = text.match(/\bfrom\s+([^,.!?]+?)(?=\s+(?:under|within|with|without|for|please)\b|[,.!?]|$)/)?.[1];
  const place = restaurantNames.find(name => normalize(text).includes(name)) ??
    (namedPlace && !/^(?:a |the |any |some )?restaurant\b/.test(namedPlace) ? normalize(namedPlace) : undefined);
  const restaurantId = [...restaurants.values()].find(row => normalize(row.name) === place)?.id;
  const namedRequest = text.match(/^(?:please )?(?:order|add|buy|get me|i want)\s+(?:\d+\s+|an?\s+)?([a-z][a-z &-]*?)(?=\s+(?:under|within|below|in|with|without|from|at|no|please)\b|[,.!]|$)/)?.[1]?.trim();
  const genericWords = /\b(?:the|a|an|and|something|anything|food|meal|dinner|lunch|breakfast|veg|vegetarian|vegan|jain|spicy|mild|medium|fast|fastest|quick|quickest|cheap|cheapest|light|nice|healthy|dessert[s]?|south indian|north indian|indo[ -]chinese|chinese|street food)\b/g;
  const literal = literalName(text);
  // Match common shorthand like "chicken biryani" to a catalogue name without
  // allowing a more general "chicken" query to select an unrelated dish.
  const shorthand = text.match(/\b(?:chicken|paneer|mutton|egg|veg)\s+biryani(?:s)?\b/)?.[0]?.replace(/biryanis$/, 'biryani');
  const specificName = literal ?? (shorthand && dishNames.some(name => name.includes(shorthand)) ? shorthand : undefined);
  const requestedDish = specificName ?? text.replace(/no\s+\w+/g, '').match(keywords)?.[0] ??
    (namedRequest?.replace(genericWords, '').trim() ? namedRequest : undefined);
  const spice = /\b(less spicy|not spicy|mild|no spice)\b/.test(text) ? 'mild' :
    /\b(medium spice|medium spicy)\b/.test(text) ? 'medium' : /\bspicy\b/.test(text) ? 'spicy' : undefined;
  const count = text.match(new RegExp('^(?:please )?(?:(?:order|reorder|add|get me|buy|i want|find|show me)\\s+)?' +
    quantityPattern + '\\s+(?:portions? of |servings? of |x )?(?=[a-z])', 'i')) ?? text.match(bareReorderQuantity) ?? text.match(new RegExp('\\bfor\\s+' + quantityPattern + '(?:\\s+(?:people|persons?|portions?|servings?))?\\b', 'i'));
  const minRating = text.match(/\b([1-5](?:\.\d)?)\s*(?:\+?\s*stars?|\+)/)?.[1];
  return {
    q: requestedDish ?? place, restaurantName: place, restaurantId, cuisine, spice, diet,
    excludeAllergens: excluded.length ? [...new Set(excluded)] : undefined,
    budget: cost !== null ? cost : undefined, maxEtaMinutes,
    quantity: count && !specificName?.startsWith(count[1] + ' ') ? quantityValue(count[1]) : undefined,
    sort: /\b(cheap(?:est)?|lowest price|affordable)\b/.test(text) ? 'price' :
      /\b(fast(?:est)?|quick(?:est)?)\b/.test(text) ? 'eta' : undefined,
    minRating: minRating ? Number(minRating) : undefined,
  };
}

const bedrockPlan = z.object({
  dish: z.string().max(60).nullable(),
  cuisine: z.enum(cuisines).nullable(),
  spice: z.enum(['mild', 'medium', 'spicy']).nullable(),
});

async function interpret(message) {
  const key = process.env.GENIE_BEDROCK_API_KEY;
  if (!key) return null;
  const endpoint = 'https://bedrock-runtime.' + (process.env.GENIE_BEDROCK_REGION || 'us-east-1') + '.amazonaws.com';
  const model = process.env.GENIE_BEDROCK_MODEL || 'us.amazon.nova-lite-v1:0';
  try {
    const response = await fetch(endpoint + '/model/' + encodeURIComponent(model) + '/converse', {
      method: 'POST', signal: AbortSignal.timeout(4500),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system: [{ text: 'Classify a food preference. Return JSON only with keys dish, cuisine, spice. Use null for any field the user did not request. Cuisine must be one of ' + cuisines.join(', ') + '. Spice must be mild, medium or spicy. Never infer permission to order.' }],
        messages: [{ role: 'user', content: [{ text: message }] }],
        inferenceConfig: { maxTokens: 150, temperature: 0 },
      }),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const output = data.output.message.content.map(part => part.text || '').join('').replace(/^```(?:json)?|\s*```$/gi, '');
    const parsed = bedrockPlan.parse(JSON.parse(output));
    return { q: parsed.dish ?? undefined, cuisine: parsed.cuisine ?? undefined, spice: parsed.spice ?? undefined };
  } catch {
    return null;
  }
}

function merge(first, second) {
  return { ...first, ...Object.fromEntries(Object.entries(second).filter(([, value]) => value !== undefined)) };
}
function editLimits(plan) {
  const { budget, diet, excludeAllergens, maxEtaMinutes } = plan;
  return { budget, diet, excludeAllergens, maxEtaMinutes };
}
function continuePlan(previous, current, changeDish = false) {
  if (!previous) return current;
  const prior = changeDish ? { ...editLimits(previous), quantity: previous.quantity } : previous;
  const excluded = [...new Set([...(previous.excludeAllergens ?? []), ...(current.excludeAllergens ?? [])])];
  return { ...merge(prior, current), excludeAllergens: excluded.length ? excluded : undefined };
}
function searchChoices(result, restaurantName) {
  return result.restaurants.filter(row => !restaurantName || normalize(row.name) === restaurantName)
    .flatMap(row => row.matchingDishes.map(dish => ({ ...dish, restaurantName: row.name })));
}
function orderSuggestions(choices) {
  const names = new Set();
  return choices.filter(dish => {
    const name = dish.name.split(' · ')[0];
    if (names.has(name)) return false;
    names.add(name);
    return true;
  }).slice(0, 3);
}
async function pastDishChoices(orders, profile, plan, usual, call) {
  const ranked = new Map();
  for (const order of orders) {
    for (const line of order.lines) {
      const restaurant = restaurants.get(line.restaurantId);
      if (!restaurant?.isOpen || restaurant.city !== profile.city ||
          (plan.restaurantName && normalize(restaurant.name) !== plan.restaurantName)) continue;
      const entry = ranked.get(line.id);
      if (entry) entry.count++;
      else ranked.set(line.id, { line, count: 1 });
    }
    if (!usual && ranked.size) break;
  }

  const entries = [...ranked.values()];
  if (usual) entries.sort((a, b) => b.count - a.count);
  const budget = Math.min(profile.budget, plan.budget ?? Infinity);
  const kitchenIds = [...new Set(entries.map(({ line }) => line.restaurantId))].slice(0, 5);
  const available = new Map();
  for (const restaurantId of kitchenIds) {
    const { restaurant, dishes: menu } = await call('get_menu', {
      restaurantId, ...editLimits(plan), spice: plan.spice, quantity: plan.quantity,
    });
    if (!restaurant.isOpen) continue;
    for (const dish of menu) available.set(dish.id, { ...dish, restaurantName: restaurant.name });
  }
  return orderSuggestions(entries.flatMap(({ line }) => {
    const dish = available.get(line.id);
    if (!dish) return [];
    const affordable = Math.floor((budget - deliveryFee) / dish.price);
    const suggestedQuantity = plan.quantity ?? Math.min(line.quantity, affordable);
    if (suggestedQuantity < 1 || suggestedQuantity > affordable) return [];
    return [{ ...dish, suggestedQuantity, previousQuantity: line.quantity }];
  }));
}
function quote(preview, hinglish) {
  const { cart } = preview;
  const items = cart.lines.map(line => line.quantity + ' × ' + line.name).join(', ');
  if (hinglish) {
    return items + ' · delivery ke saath ' + rupees(cart.total) + ' · lagbhag ' + cart.etaMinutes +
      ' min. Address: ' + cart.profile.address + '. ' +
      (preview.requiresSecondConfirmation ? 'Total ₹2,000 se zyada hai. Dobara review ke liye haan bolo.' :
        'Order place karne ke liye haan bolo.');
  }
  return items + ' · ' + rupees(cart.total) + ' including delivery · about ' + cart.etaMinutes +
    ' min. Deliver to ' + cart.profile.address + '. ' +
    (preview.requiresSecondConfirmation
      ? 'This is over ₹2,000. Say yes to review it once more.'
      : 'Say yes to place the order.');
}

export async function runGenie({ store, commerce, userId, message, action, emit = () => {}, contextOptions = {} }) {
  const session = await connectGenie(commerce, userId);
  const call = async (name, args = {}) => {
    emit('tool', { name, state: 'running' });
    try {
      const data = await session.call(name, args);
      emit('tool', { name, state: 'done' });
      return data;
    } catch (error) {
      emit('tool', { name, state: 'failed', code: error.code });
      throw error;
    }
  };
  const save = data => store.mutate(userId, state => { state.chat = data; });
  const answer = (text, extra = {}) => {
    for (const chunk of text.match(/\S+\s*|\s+/g) ?? []) emit('text', { delta: chunk });
    emit('result', { text, ...extra });
    return { text, ...extra };
  };
  const suggest = async (text, options, plan, hinglish, extra = {}) => {
    await save({ options, plan, hinglish });
    const { profile, chatAllergens = [] } = await store.read(userId);
    const diet = stricterDiet(profile.diet, plan.diet);
    const appliedFilters = {
      budget: Math.min(profile.budget, plan.budget ?? Infinity),
      maxEtaMinutes: plan.maxEtaMinutes,
      diets: diet === 'nonveg' ? [] : [diet],
      excludeAllergens: [...new Set([...profile.allergens, ...chatAllergens, ...(plan.excludeAllergens ?? [])].map(allergen))],
    };
    return answer(text, { ...extra, appliedFilters, options: options.map(dish => {
      const suggestedQuantity = dish.suggestedQuantity ?? plan.quantity ?? 1;
      return { ...dish, suggestedQuantity, estimatedDeliveredTotal: dish.price * suggestedQuantity + deliveryFee };
    }) });
  };
  const preview = async (id, hinglish) => {
    const data = await call('preview_order', id ? { previousConfirmationId: id } : {});
    await save({ pending: { id: data.confirmationId, second: data.requiresSecondConfirmation }, hinglish });
    return answer(quote(data, hinglish), { preview: data.cart, awaitingConfirmation: true,
      confirmationStage: data.confirmationStage });
  };

  try {
    const { chat, profile, allergyClarification } = await store.read(userId);
    const text = simplify(message ?? '');
    const normalizedRequest = requestText(text);
    const hinglish = hinglishWords.test(text) || chat?.hinglish === true;
    const report = allergyReport(text, normalizedRequest, allergyClarification);
    const disclosed = report.allergens;
    const pendingAllergy = disclosed.length || report.needsClarification
      ? await commerce.recordAllergyDisclosure(userId, report) : allergyClarification;
    const tracking = !action && /\b(track|status|where(?:'s| is) my order)\b/.test(text);
    const cancel = !action && text.match(/\bcancel (?:my |the |last )?(?:([a-f0-9-]{36}) )?order\b/);
    if (pendingAllergy && !tracking && !cancel && action?.type !== 'remove' &&
        !/^(?:please )?remove\b/.test(text) && !negative.test(text)) {
      await save({ hinglish });
      return answer('I need to clarify the allergy before recommending a meal. Which allergen did you mean? You can reply “I meant” followed by its name.');
    }
    if (report.resolves && !pendingAllergy) {
      await save({ hinglish });
      return answer('I’ll exclude ' + disclosed.join(', ') + '. What would you like to order?');
    }
    if (!action && positive.test(text)) {
      if (!chat?.pending) return answer('There is no current order preview. Would you like me to review your cart?');
      await save(null);
      if (chat.pending.second) return await preview(chat.pending.id, hinglish);
      const order = await call('place_order', { confirmationId: chat.pending.id });
      return answer(hinglish ? 'Order place ho gaya · ' + rupees(order.total) + '. Delivery ka status yahin dikhega.' :
        'Order placed for ' + rupees(order.total) + '. I’ll show its delivery progress here.', { order });
    }
    if (!action && negative.test(text)) {
      await save(null);
      return answer('I’ll keep the items in your cart. You can review them again whenever you’re ready.');
    }
    if (tracking) {
      const order = await call('track_order', {});
      return answer('Your order is ' + order.status.toLowerCase().replaceAll('_', ' ') + '.', { order });
    }
    if (cancel) {
      await save(null);
      const order = await call('cancel_order', { orderId: cancel[1] });
      return answer('Your order was cancelled.', { order });
    }
    const waitingFor = chat?.clarifying?.numericField;
    const corrected = numericReply(normalizedRequest, waitingFor);
    const reorder = text.match(/\b(my usual|reorder|last meal)\b/)?.[1];
    const resumeReorder = corrected !== undefined && chat?.clarifying?.reorder;
    if (!action && (reorder || resumeReorder)) {
      await save(null);
      const previous = (await commerce.listOrders(userId)).filter(order => order.status !== 'CANCELLED');
      if (!previous.length) return answer('There’s no past order to reorder. What would you like this time?');
      const current = await call('view_cart');
      if (current.lines.length) return answer('Your cart already has items. Would you like to review it before reordering?');
      const request = resumeReorder ? { ...chat.clarifying.plan, [waitingFor]: corrected } :
        continuePlan(chat?.clarifying?.plan ?? chat?.plan, parseRequest(text), true);
      const plan = { ...editLimits(request), spice: request.spice, restaurantName: request.restaurantName,
        quantity: request.quantity };
      for (const [field, [min, max, question]] of Object.entries(numericQuestions)) {
        if (plan[field] !== undefined && (plan[field] < min || plan[field] > max)) {
          await save({ clarifying: { plan, numericField: field, reorder: reorder ?? resumeReorder }, hinglish });
          return answer(question);
        }
      }
      const items = await pastDishChoices(previous, profile, plan, (reorder ?? resumeReorder) === 'my usual', call);
      if (items.length) {
        return await suggest('These dishes from your past orders fit your current preferences. Choose one to add it again.',
          items, plan, hinglish);
      }
      const found = await call('search_restaurants', {
        ...editLimits(plan), spice: plan.spice, q: plan.restaurantName, quantity: plan.quantity,
      });
      const alternatives = orderSuggestions(searchChoices(found, plan.restaurantName));
      if (!alternatives.length) {
        return answer('Your past dishes don’t match what’s available under your current preferences. What would you like to try?');
      }
      return await suggest('Your past dishes don’t fit your current preferences. These alternatives do.', alternatives, plan, hinglish);
    }

    await save(null);
    if (action?.type === 'preview' || /^(?:preview|checkout|review|show)(?: (?:my|the|order)?)? ?(?:cart|order)?[.!]*$/.test(text) ||
        /^(?:place|confirm) my order[.!]*$/.test(text)) return await preview(undefined, hinglish);

    const pick = text.match(/^(?:(?:add|order|choose)\s+)?(?:option\s+)?(first|second|third|[1-3])(?:\s+one)?[.!]*$/);
    if (action?.type === 'select' || (pick && chat?.options)) {
      const index = { first: 0, second: 1, third: 2 }[pick?.[1]] ?? Number(pick?.[1]) - 1;
      const option = action ? chat?.options?.find(candidate => candidate.id === action.dishId) : chat.options[index];
      if (!option) return answer('Those options have expired. What would you like to look for?');
      await call('add_to_cart', {
        dishId: option.id, quantity: option.suggestedQuantity ?? chat.plan.quantity, ...editLimits(chat.plan),
      });
      return await preview(undefined, hinglish);
    }

    const current = parseRequest(text);
    if (corrected !== undefined) current[waitingFor] = corrected;
    const set = text.match(new RegExp('(?:make (?:it|that)|change (?:it|that) to|set (?:it|quantity) to)\\s+' + quantityPattern + '\\b'));
    const swap = text.match(/\b(?:swap|replace|change)\s+(?:the\s+)?(.*?)\s+(?:for|with|to)\s+(.+)/i);
    const remove = text.match(/^(?:please )?remove\s+(?:the\s+)?(.+)/);
    const resumeEdit = !action && !ordersWord.test(normalizedRequest) && !browsing.test(text) ? chat?.pendingEdit : null;
    if (action?.type === 'quantity' || action?.type === 'remove' || set || swap || remove || resumeEdit) {
      const cart = await call('view_cart');
      const target = swap?.[1] ?? remove?.[1] ?? (resumeEdit && !set ? text : '');
      const name = normalize(target.replace(/^the\s+/, '').replace(/[.!?]+$/, ''));
      const matches = cart.lines.filter(row => action ? row.id === action.dishId : normalize(row.name).includes(name));
      const line = matches.length === 1 ? matches[0] : null;
      const count = action?.quantity ?? (set ? quantityValue(set[1]) : resumeEdit?.quantity);
      const limits = continuePlan(resumeEdit?.limits, editLimits(current));
      if (!line) {
        if (cart.lines.length && count !== undefined && !action) await save({ pendingEdit: { quantity: count, limits }, hinglish });
        return answer(cart.lines.length ? 'Which item in your cart should I change?' : 'Your cart is empty. What would you like to order?');
      }
      if (remove || action?.type === 'remove' || count === 0) {
        const updated = await call('add_to_cart', { dishId: line.id, operation: 'remove' });
        return updated.lines.length ? await preview(undefined, hinglish) : answer('Your cart is empty now.');
      }
      if (swap) {
        const { q, spice, ...replacementPlan } = parseRequest(swap[2]);
        const constraints = continuePlan(limits, editLimits(replacementPlan));
        const replacementBudget = Math.min(constraints.budget ?? cart.budget, cart.budget) - (cart.subtotal - line.lineTotal);
        if (replacementBudget <= cart.deliveryFee) return answer('There isn’t room for a replacement within your cart budget.');
        const { dishes: matches } = await call('get_menu', {
          restaurantId: line.restaurantId, q, spice: spice ?? (swap[2].includes('less') ? 'mild' : undefined),
          ...constraints, budget: replacementBudget, quantity: line.quantity,
        });
        const replacement = matches.find(dish => dish.id !== line.id);
        if (!replacement) return answer('I couldn’t find a suitable replacement at that restaurant. Which dish would you like instead?');
        await call('add_to_cart', { dishId: replacement.id, replaceDishId: line.id, quantity: line.quantity, ...editLimits(constraints) });
      } else {
        await call('add_to_cart', { dishId: line.id, operation: 'set', quantity: count, ...limits });
      }
      return await preview(undefined, hinglish);
    }

    const contextWanted = !action && /\b(?:weather|temperature|rainy|meal time|time of day|eat right now|eat now|suggest for (?:breakfast|lunch|dinner|snacks))\b/i.test(text);
    if (contextWanted && !ordersWord.test(normalizedRequest)) {
      const plan = continuePlan(chat?.clarifying?.plan ?? chat?.plan, current,true);
      for (const [field,[min,max,question]] of Object.entries(numericQuestions)) {
        if (plan[field] !== undefined && (plan[field] < min || plan[field] > max)) {
          await save({clarifying:{plan,numericField:field},hinglish});return answer(question);
        }
      }
      const period = text.match(/\b(breakfast|lunch|dinner|snacks?)\b/)?.[1]?.replace(/snacks/,'snack') ?? mealPeriod(contextOptions.now?.() ?? Date.now());
      const weatherRequested = /\b(weather|temperature|rainy)\b/.test(text);
      const weather = weatherRequested ? await getCityWeather(profile.city,{fetcher:contextOptions.fetcher}) : null;
      const {restaurantName,...filters}=plan;
      const result=await call('search_restaurants',{...filters,limit:20});
      const choices=orderSuggestions(rankForContext(searchChoices(result,restaurantName),period,weather));
      const context={period,weather,weatherRequested};
      if(!choices.length)return answer('I couldn’t find a compatible meal within your preferences. Would you like to change the dish or delivery time?',{context});
      const label=weather ? weather.temperature+'°C, '+weather.label+' conditions in '+profile.city+' · Open-Meteo.' : weatherRequested ? 'Live weather is unavailable; using meal-time preferences instead.' : 'Meal-time suggestions for '+period+' in India.';
      return await suggest(label+' These available dishes fit your saved preferences.',choices,plan,hinglish,{context});
    }

    const previous = chat?.clarifying?.plan ?? chat?.plan;
    let plan = continuePlan(previous, current, alternateDish.test(text));
    const explicit = !/\b(?:do not|don't|never)\s+(?:order|buy|place|add)\b/.test(text) &&
      (ordersWord.test(normalizedRequest) || (!browsing.test(text) && (chat?.clarifying?.explicit || (current.q && current.quantity !== undefined))));
    if (!plan.q && !plan.cuisine && !plan.spice && !plan.diet && !plan.budget && !plan.maxEtaMinutes) {
      const fallback = await interpret(text);
      if (fallback) plan = merge(plan, fallback);
    }
    for (const [field, [min, max, question]] of Object.entries(numericQuestions)) {
      if (plan[field] !== undefined && (plan[field] < min || plan[field] > max)) {
        await save({ clarifying: { plan, explicit, numericField: field }, hinglish });
        return answer(question);
      }
    }
    const { restaurantName, ...filters } = plan;
    if (restaurantName && !plan.restaurantId && !restaurantNames.includes(restaurantName)) {
      await save({ clarifying: { plan: editLimits(plan), explicit }, hinglish });
      return answer('I couldn’t find that restaurant in the available catalogue. Would you like to choose another restaurant?');
    }
    // An explicit dish request never falls back to an unrelated food. Only names and structured fields cross into Genie.
    const foodCue = plan.q || plan.cuisine || plan.spice || plan.diet || plan.budget || plan.maxEtaMinutes || plan.sort || alternateDish.test(text);
    if (!foodCue) {
      await save({ clarifying: { plan, explicit }, hinglish });
      if (disclosed.length) return answer('I’ll exclude ' + disclosed.join(', ') + '. What would you like to eat?');
      return answer('What are you in the mood for, or what budget should I use?');
    }
    const result = await call('search_restaurants', filters);
    const choices = searchChoices(result, restaurantName);
    const cap = Math.min(plan.budget ?? Infinity, profile.budget);
    if (!choices.length) {
      await save({ clarifying: { plan, explicit }, hinglish });
      return answer('I couldn’t find an available match within your preferences and ' + rupees(cap) +
        ' budget. ' + (plan.quantity > 1 ? 'I won’t exceed your saved budget; orders above ₹2,000 require a second approval. Would you like fewer portions or to update your budget?'
          : 'Would you like to try a different dish or delivery time?'));
    }
    if (explicit) {
      const best = choices[0];
      await call('add_to_cart', { dishId: best.id, quantity: plan.quantity, ...editLimits(plan) });
      return await preview(undefined, hinglish);
    }
    const options = [...new Map(choices.map(dish => [dish.name.split(' · ')[0], dish])).values()].slice(0, 3);
    return await suggest('I found ' + (options.length === 1 ? 'one option' : options.length + ' options') +
      ' in ' + profile.city + '. Choose one to add it to your cart.', options, plan, hinglish);
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    return answer(error.message, { code: error.code });
  } finally {
    await session.close();
  }
}
