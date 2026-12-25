import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  allergensSchema, constraintIssue, deliveryFee, dietSchema, dishes, distanceKm, eta, filteredMenu,
  findRestaurant, profileSchema, restaurants, search, spiceSchema, stricterDiet, viewDish, viewRestaurant,
} from './catalogue.js';
import { DomainError } from './store.js';

const key = z.string().min(1).max(100);
const price = z.number().int().min(1).max(50000);
const quantity = z.number().int().min(1).max(30);
const status = z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']);
const filter = {
  q: z.string().trim().max(100).optional(),
  diet: dietSchema.optional(), veg: z.boolean().optional(),
  excludeAllergens: allergensSchema.optional(), spice: spiceSchema.optional(),
  maxPrice: price.optional(), budget: price.optional(), quantity: quantity.optional(),
  maxEtaMinutes: z.number().int().min(1).max(240).optional(),
  sort: z.enum(['rating', 'price', 'eta']).optional(),
};

const dishShape = z.object({
  id: key, restaurantId: key, name: z.string(), diet: z.enum(['veg', 'jain', 'egg', 'nonveg']),
  vegetarian: z.boolean(), jainFriendly: z.boolean(), allergens: z.array(z.string()),
  spice: spiceSchema, spiceLevel: z.number().int().min(0).max(5).optional(), price, prepMinutes: z.number(), rating: z.number(), etaMinutes: z.number(),
});
const restaurantShape = z.object({
  id: key, name: z.string(), city: z.string(), area: z.string(), cuisine: z.string(),
  rating: z.number(), isOpen: z.boolean(), distanceKm: z.number(),
});
const totalsShape = z.object({
  lines: z.array(dishShape.extend({ restaurantName: z.string(), quantity, lineTotal: z.number() })),
  subtotal: z.number(), deliveryFee: z.number(), total: z.number(), etaMinutes: z.number(),
  budget: z.number(),
});
const cartShape = totalsShape.extend({ revision: z.number(), profile: profileSchema });
const orderShape = totalsShape.extend({ orderId: key, address: z.string(), status, createdAt: z.string(), timeline: z.array(
  z.object({ status, at: z.string() })) });

export const toolDefinitions = {
  search_restaurants: {
    description: 'Find restaurants and compatible dishes at the delivery address. Search dish or restaurant names with q. maxPrice caps one dish; budget includes the delivery fee. ETA includes preparation and travel.',
    input: z.object({ ...filter, city: z.string().max(50).optional(), restaurantId: key.optional(), cuisine: z.string().max(60).optional(),
      includeClosed: z.boolean().optional(), minRating: z.number().min(0).max(5).optional(),
      limit: z.number().int().min(1).max(20).optional() }),
    output: z.object({ restaurants: z.array(restaurantShape.extend({
      minimumEtaMinutes: z.number(), matchingCount: z.number(), matchingDishes: z.array(dishShape),
    })) }),
  },
  get_menu: {
    description: 'Read a restaurant menu with the same safety, price and ETA filters as search. Use its restaurantId.',
    input: z.object({ restaurantId: key, ...filter }),
    output: z.object({ restaurant: restaurantShape, dishes: z.array(dishShape) }),
  },
  add_to_cart: {
    description: 'Add a dish by dishId, set its quantity, remove it, or replace one dish atomically using replaceDishId. Extra constraints tighten the existing cart. Review the resulting cart before purchase.',
    input: z.object({ dishId: key, quantity: quantity.optional(), operation: z.enum(['add', 'set', 'remove']).optional(),
      replaceDishId: key.optional(), budget: price.optional(), diet: dietSchema.optional(),
      excludeAllergens: allergensSchema.optional(), maxEtaMinutes: filter.maxEtaMinutes,
    }),
    output: cartShape,
  },
  view_cart: { description: 'Read the current cart and relevant profile.', input: z.object({}), output: cartShape },
  preview_order: {
    description: 'Create a five-minute confirmation ID and present the address, items and total for explicit approval. Above ₹2,000, after the user first agrees, preview again with previousConfirmationId and request a second yes before place_order.',
    input: z.object({ previousConfirmationId: key.optional() }),
    output: z.object({ cart: cartShape, confirmationId: key, expiresAt: z.string(),
      requiresSecondConfirmation: z.boolean(), confirmationStage: z.enum(['initial', 'final']) }),
  },
  place_order: {
    description: 'Place only after the user explicitly approves an unexpired preview. Pass the final confirmationId for orders above ₹2,000. IDs are single-use and bound to the exact cart.',
    input: z.object({ confirmationId: key }),
    output: orderShape,
  },
  track_order: {
    description: 'Track one of your orders, or the most recent if you omit orderId.',
    input: z.object({ orderId: key.optional() }),
    output: orderShape,
  },
  cancel_order: {
    description: 'Cancel one of your orders before dispatch. Pass orderId or omit it for your most recent order.',
    input: z.object({ orderId: key.optional() }),
    output: orderShape,
  },
};

function scopeFilters(input) {
  return { ...input, diet: input.veg && !['jain', 'veg'].includes(input.diet) ? 'veg' : input.diet };
}

function orderingProfile({ profile, chatAllergens = [] }) {
  return { ...profile, allergens: [...new Set([...profile.allergens, ...chatAllergens])] };
}

function readCart(state) {
  const { profile, cart } = state;
  const lines = cart.lines.map(line => {
    const dish = dishes.get(line.dishId);
    const restaurant = restaurants.get(dish.restaurantId);
    return { ...viewDish(dish, restaurant, profile), restaurantName: restaurant.name,
      quantity: line.quantity, lineTotal: dish.price * line.quantity };
  });
  const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  const fee = lines.length ? deliveryFee : 0;
  return {
    lines, subtotal, deliveryFee: fee, total: subtotal + fee, profile,
    etaMinutes: Math.max(0, ...lines.map(line => line.etaMinutes)), revision: cart.revision,
    budget: Math.min(profile.budget, cart.limits?.budget ?? Infinity),
  };
}

function validateCart(state) {
  if (state.allergyClarification) {
    throw new DomainError('allergy_clarification_required', 'Clarify the allergy with Genie before adding items or checking out.', 409);
  }
  const { cart } = state;
  const profile = orderingProfile(state);
  const limits = cart.limits ?? {};
  for (const line of cart.lines) {
    const dish = dishes.get(line.dishId);
    const restaurant = findRestaurant(profile, dish.restaurantId);
    if (!restaurant.isOpen) throw new DomainError('restaurant_closed', 'This restaurant is closed.', 409);
    const issue = constraintIssue(dish, profile, limits);
    if (issue === 'diet_violation') throw new DomainError(issue, dish.name + ' conflicts with your diet.');
    if (issue === 'allergen_violation') throw new DomainError(issue, dish.name + ' contains an excluded allergen.');
    if (limits.maxEtaMinutes && eta(profile, restaurant, dish) > limits.maxEtaMinutes) {
      throw new DomainError('eta_exceeded', 'This dish exceeds your delivery time limit.');
    }
  }
  const view = readCart(state);
  if (view.total > view.budget) throw new DomainError('budget_exceeded', 'That would put the cart over ₹' + view.budget + '.');
  return view;
}

function tighterLimits(previous, input) {
  const minimum = (a, b) => Math.min(a ?? Infinity, b ?? Infinity);
  return {
    budget: minimum(previous.budget, input.budget),
    maxEtaMinutes: minimum(previous.maxEtaMinutes, input.maxEtaMinutes),
    diet: stricterDiet(previous.diet ?? 'nonveg', input.diet),
    excludeAllergens: [...new Set([...(previous.excludeAllergens ?? []), ...(input.excludeAllergens ?? [])])],
  };
}
function editCart(state, input) {
  const { cart, profile } = state;
  const dish = dishes.get(input.dishId);
  if (!dish) throw new DomainError('dish_not_found', 'Dish not found.', 404);
  const operation = input.operation ?? 'add';
  if (operation === 'remove') {
    if (input.replaceDishId) throw new DomainError('invalid_edit', 'A removal cannot replace another dish.');
    cart.lines = cart.lines.filter(line => line.dishId !== input.dishId);
  } else {
    findRestaurant(profile, dish.restaurantId);
    if (input.replaceDishId) {
      if (!cart.lines.some(line => line.dishId === input.replaceDishId)) {
        throw new DomainError('invalid_edit', 'The dish to replace is absent from the cart.');
      }
      cart.lines = cart.lines.filter(line => line.dishId !== input.replaceDishId);
    }
    const line = cart.lines.find(entry => entry.dishId === dish.id);
    const count = (input.quantity ?? 1) + (operation === 'add' ? line?.quantity ?? 0 : 0);
    if (count > 30) throw new DomainError('quantity_limit', 'Each dish can have at most 30 portions.');
    if (line) line.quantity = count;
    else cart.lines.push({ dishId: dish.id, quantity: count });
  }
  cart.limits = cart.lines.length ? tighterLimits(cart.limits ?? {}, input) : undefined;
  cart.revision++;
  state.confirmation = null;
  return operation === 'remove' ? readCart(state) : validateCart(state);
}

const steps = [
  ['PLACED', 0], ['ACCEPTED', 12], ['PREPARING', 25], ['OUT_FOR_DELIVERY', 50], ['DELIVERED', 80],
];
const asIso = milliseconds => new Date(milliseconds).toISOString();
function readOrder(record, now, simulatorScale) {
  const { cancelledAt, created, ...order } = record;
  const stop = cancelledAt ?? now;
  const timeline = steps.map(([status, seconds]) => ({ status, time: created + seconds * 1000 * simulatorScale }))
    .filter(step => step.time <= stop).map(step => ({ status: step.status, at: asIso(step.time) }));
  if (cancelledAt !== undefined) timeline.push({ status: 'CANCELLED', at: asIso(cancelledAt) });
  return { ...order, createdAt: asIso(created), status: timeline.at(-1).status, timeline };
}
function ownedOrder(state, id) {
  const order = id ? state.orders.find(row => row.orderId === id) : state.orders.at(-1);
  if (!order) throw new DomainError('order_not_found', 'No matching order was found.', 404);
  return order;
}
function mustBeCurrent(state, id, now) {
  const proof = state.confirmation;
  if (!id || proof?.id !== id || proof.expires <= now || proof.revision !== state.cart.revision) {
    throw new DomainError('invalid_confirmation', 'This confirmation is invalid or expired. Preview the current cart again.', 409);
  }
  return proof;
}

export function createCommerce(store, { clock = Date.now, simulatorScale = 1 } = {}) {
  const handlers = {
    search_restaurants: async (id, input) => ({ restaurants: search(orderingProfile(await store.read(id)), scopeFilters(input)) }),
    get_menu: async (id, input) => {
      const profile = orderingProfile(await store.read(id));
      const restaurant = findRestaurant(profile, input.restaurantId);
      const distance = distanceKm(profile, restaurant);
      return { restaurant: viewRestaurant(restaurant, profile, distance),
        dishes: filteredMenu(restaurant, profile, scopeFilters(input), distance) };
    },
    add_to_cart: (id, input) => store.mutate(id, state => editCart(state, input)),
    view_cart: async id => readCart(await store.read(id)),
    preview_order: (id, input) => store.mutate(id, state => {
      const cart = validateCart(state);
      if (!cart.lines.length) throw new DomainError('empty_cart', 'Add an item before previewing your order.');
      const now = clock();
      const highValue = cart.total > 2000;
      if (input.previousConfirmationId) {
        const previous = mustBeCurrent(state, input.previousConfirmationId, now);
        if (!highValue || previous.stage !== 'initial') {
          throw new DomainError('invalid_confirmation', 'This preview does not require a second approval.');
        }
      }
      const stage = highValue && !input.previousConfirmationId ? 'initial' : 'final';
      const proof = { id: randomUUID(), expires: now + 300000, revision: cart.revision, stage };
      state.confirmation = proof;
      return { cart, confirmationId: proof.id, expiresAt: asIso(proof.expires),
        requiresSecondConfirmation: stage === 'initial', confirmationStage: stage };
    }),
    place_order: (id, input) => store.mutate(id, state => {
      const now = clock();
      const proof = mustBeCurrent(state, input.confirmationId, now);
      const { profile, revision, ...cart } = validateCart(state);
      if (cart.total > 2000 && proof.stage !== 'final') {
        throw new DomainError('additional_confirmation_required', 'This order is over ₹2,000. Request a second preview and explicit approval.', 409);
      }
      const record = { ...cart, orderId: randomUUID(), created: now, address: profile.address };
      state.orders.push(record);
      state.cart = { lines: [], revision: revision + 1 };
      state.confirmation = null;
      state.group = null; // A placed order closes its invitation, never reuses it for a new cart.
      return readOrder(record, now, simulatorScale);
    }),
    track_order: async (id, input) => readOrder(ownedOrder(await store.read(id), input.orderId), clock(), simulatorScale),
    cancel_order: (id, input) => store.mutate(id, state => {
      const order = ownedOrder(state, input.orderId);
      const now = clock();
      const current = readOrder(order, now, simulatorScale);
      if (current.status === 'CANCELLED') return current;
      if (['DELIVERED', 'OUT_FOR_DELIVERY'].includes(current.status)) {
        throw new DomainError('order_dispatched', 'This order is already dispatched and cannot be cancelled.', 409);
      }
      order.cancelledAt = now;
      return readOrder(order, now, simulatorScale);
    }),
  };
  function expectGroup(state, invite) {
    if(!invite||state.group?.hash!==invite.hash||state.group.expires<=clock()){
      throw new DomainError('group_expired','This group invitation has expired or was closed.',404);
    }
  }
  function sharedCart(state) {
    const {profile,revision, ...cart}=readCart(state);
    return {...cart,city:profile.city,revision};
  }
  async function resolveInvite(token) {
    const invite=await store.invite(token,clock());
    if(!invite)throw new DomainError('group_expired','This group invitation has expired or was closed.',404);
    return invite;
  }
  function groupChoices(owner,guest,guestId) {
    const cart=sharedCart(owner);
    if(owner.profile.city!==guest.profile.city||owner.allergyClarification||guest.allergyClarification) return [];
    const a=orderingProfile(owner), b=orderingProfile(guest), limits=owner.cart.limits??{};
    const profile={...a,diet:stricterDiet(stricterDiet(a.diet,b.diet),limits.diet),
      allergens:[...a.allergens,...b.allergens,...(limits.excludeAllergens??[])],
      budget:Math.min(b.budget-(owner.group?.contributions?.[guestId]??0),cart.budget-cart.subtotal)};
    if(profile.budget<=deliveryFee)return [];
    return search(profile,{maxEtaMinutes:limits.maxEtaMinutes??undefined,limit:20}).flatMap(r=>r.matchingDishes.map(d=>({...d,restaurantName:r.name}))).slice(0,24);
  }
  return {
    async createGroup(id) {
      const invite=await store.createInvite(id,clock()+24*60*60*1000);
      await store.mutate(id,state=>{state.group={hash:invite.hash,expires:invite.expires,contributions:{}}});
      return {invite:invite.token,expiresAt:asIso(invite.expires)};
    },
    async closeGroup(id) {
      return store.mutate(id,state=>{state.group=null;return {closed:true}});
    },
    async groupStatus(id) {
      const state=await store.read(id);
      return {active:!!state.group&&state.group.expires>clock(),cart:sharedCart(state)};
    },
    async groupView(id,token) {
      const invite=await resolveInvite(token), owner=await store.read(invite.ownerId), guest=await store.read(id);
      expectGroup(owner,invite);
      return {cart:sharedCart(owner),choices:groupChoices(owner,guest,id),
        cityMatches:owner.profile.city===guest.profile.city,owner:id===invite.ownerId,
        expiresAt:asIso(invite.expires)};
    },
    async groupAdd(id,token,input) {
      const invite=await resolveInvite(token);
      const guest=await store.read(id);
      if(guest.allergyClarification)throw new DomainError('allergy_clarification_required','Clarify your allergy before contributing.',409);
      return store.mutate(invite.ownerId,owner=>{
        expectGroup(owner,invite);
        if(id===invite.ownerId)throw new DomainError('group_owner','Use your own cart to add items.');
        if(owner.profile.city!==guest.profile.city)throw new DomainError('group_city','Set your profile to the group delivery city.');
        const dish=dishes.get(input.dishId);if(!dish)throw new DomainError('dish_not_found','Dish not found.',404);
        const issue=constraintIssue(dish,orderingProfile(guest));
        if(issue)throw new DomainError(issue,'This dish conflicts with your saved preferences.');
        const spent=owner.group.contributions?.[id]??0;
        if(spent+dish.price*input.quantity+deliveryFee>guest.profile.budget)throw new DomainError('budget_exceeded','This contribution exceeds your saved budget.');
        editCart(owner,{dishId:input.dishId,quantity:input.quantity});
        owner.group.contributions??={};owner.group.contributions[id]=spent+dish.price*input.quantity;
        return {cart:sharedCart(owner),choices:groupChoices(owner,guest,id),cityMatches:true,owner:false,expiresAt:asIso(invite.expires)};
      });
    },
    async invoke(id, name, args) {
      if (!Object.hasOwn(toolDefinitions, name)) throw new DomainError('unknown_tool', 'Unknown commerce operation.', 404);
      return handlers[name](id, toolDefinitions[name].input.parse(args));
    },
    async listOrders(id) {
      const { orders } = await store.read(id);
      const now = clock();
      return orders.slice(-20).reverse().map(order => readOrder(order, now, simulatorScale));
    },
    recordAllergyDisclosure(id, { allergens, needsClarification, resolves }) {
      return store.mutate(id, state => {
        const existing = orderingProfile(state).allergens;
        const additions = allergens.filter(name => !existing.includes(name));
        const current = state.allergyClarification ?? null;
        const pending = needsClarification ? randomUUID() :
          current && resolves === current && allergens.length ? null : current;
        if (!additions.length && pending === current) return current;
        state.chatAllergens = [...(state.chatAllergens ?? []), ...additions];
        state.allergyClarification = pending;
        state.cart.revision++;
        state.confirmation = null;
        return pending;
      });
    },
    updateProfile(id, profile) {
      return store.mutate(id, state => {
        const previous = state.profile;
        state.profile = profile;
        if (previous.allergens.length !== profile.allergens.length ||
            previous.allergens.some(name => !profile.allergens.includes(name))) {
          delete state.chatAllergens;
        }
        if (previous.city !== profile.city || previous.latitude !== profile.latitude || previous.longitude !== profile.longitude) {
          state.cart.lines = [];
          state.group = null;
        }
        const effectiveProfile = orderingProfile(state);
        state.cart.lines = state.cart.lines.filter(line => !constraintIssue(dishes.get(line.dishId), effectiveProfile));
        if (!state.cart.lines.length) delete state.cart.limits;
        if (readCart(state).total > profile.budget) state.cart = { lines: [], revision: state.cart.revision };
        state.cart.revision++;
        state.confirmation = null;
        state.chat = null;
        return profile;
      });
    },
  };
}
