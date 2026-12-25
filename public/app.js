import { mountVoice } from './voice.js';
const $ = selector => document.querySelector(selector);
const messages = $('#messages');
const input = $('#message');
const send = $('#send');
const accountDialog = $('#account-dialog');
const profileDialog = $('#profile-dialog');
const ordersDialog = $('#orders-dialog');
const money = new Intl.NumberFormat('en-IN');
const rupee = amount => '₹' + money.format(amount);
const diets = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' };
const state = {
  profile: null, signup: false, busy: false, orderStreams: new Map(),
  cities: [], defaults: { city: 'Bengaluru', address: 'Indiranagar · Demo address', diet: 'veg', allergens: ['peanut'], budget: 500 },
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(label, className, handler) {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}
async function request(path, method = 'GET', data) {
  const response = await fetch(path, {
    method, ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  const result = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(result?.message ?? 'Twiggy is unavailable at the moment.');
  return result;
}
function showProfile() {
  const profile = state.profile ?? state.defaults;
  $('#city').textContent = profile.city;
  $('#account').textContent = state.profile ? 'Profile' : 'Sign in';
  $('#logout').hidden = !state.profile;
  const labels = [diets[profile.diet], ...profile.allergens.map(item => 'No ' + item), rupee(profile.budget) + ' budget'];
  $('#preferences').replaceChildren(...labels.map(item => el('span', '', item)));
}
function profileValues(form) {
  const data = new FormData(form);
  return {
    city: data.get('city'), address: data.get('address'), diet: data.get('diet'),
    allergens: data.get('allergens').split(',').map(value => value.trim()).filter(Boolean),
    budget: Number(data.get('budget')),
  };
}
function showProfileDialog() {
  const form = $('#profile-form');
  const profile = state.profile ?? state.defaults;
  for (const name of ['city', 'address', 'diet', 'budget']) form.elements[name].value = profile[name];
  form.elements.allergens.value = profile.allergens.join(', ');
  $('#profile-error').textContent = '';
  profileDialog.showModal();
}
async function ensureSession(profile = state.defaults) {
  if (state.profile) return;
  const result = await request('/api/auth/demo', 'POST', profile);
  state.profile = result.profile;
  showProfile();
}
function emptyCart() {
  const box = el('div', 'empty');
  const icon = el('div', 'bag-wrap empty-icon');
  icon.setAttribute('aria-hidden', 'true');
  icon.append(el('span', 'bag'));
  box.append(icon, el('strong', '', 'Your cart is empty'), el('p', '', 'Find a meal with Genie to get started.'));
  return box;
}
function cartView(cart) {
  const totalCount = cart.lines.reduce((sum, line) => sum + line.quantity, 0);
  $('#cart-count').textContent = totalCount + (totalCount === 1 ? ' item' : ' items');
  if (!totalCount) return $('#cart-content').replaceChildren(emptyCart());
  const content = el('div', 'cart-items');
  for (const line of cart.lines) {
    const row = el('div', 'cart-line');
    const description = el('div');
    description.append(el('strong', '', line.name), el('small', '', line.restaurantName));
    const adjust = count => chat({ action: { type: count === 0 ? 'remove' : 'quantity', dishId: line.id, quantity: count } },
      count === 0 ? 'Remove ' + line.name : 'Set ' + line.name + ' quantity to ' + count);
    const minus = button('−', '', () => adjust(line.quantity - 1));
    const plus = button('+', '', () => adjust(line.quantity + 1));
    minus.setAttribute('aria-label', 'Decrease ' + line.name + ' quantity');
    plus.setAttribute('aria-label', 'Increase ' + line.name + ' quantity');
    plus.disabled = line.quantity >= 30;
    const stepper = el('div', 'stepper');
    stepper.append(minus, el('span', '', line.quantity), plus);
    row.append(description, el('strong', '', rupee(line.lineTotal)), stepper);
    content.append(row);
  }
  const totals = el('div', 'cart-totals');
  for (const [label, value] of [['Subtotal', cart.subtotal], ['Delivery', cart.deliveryFee], ['Total', cart.total]]) {
    const row = el('p', label === 'Total' ? 'grand' : '');
    row.append(el('span', '', label), el('span', '', rupee(value)));
    totals.append(row);
  }
  content.append(totals, button('Review order · ' + cart.etaMinutes + ' min', 'primary',
    () => chat({ action: { type: 'preview' } }, 'Review my order')));
  $('#cart-content').replaceChildren(content);
}
async function refreshCart() {
  if (!state.profile) return cartView({ lines: [] });
  cartView(await request('/api/cart'));
}
function append(node) {
  messages.append(node);
  messages.scrollTop = messages.scrollHeight;
}
const statusLabels = {
  PLACED: 'Placed', ACCEPTED: 'Accepted', PREPARING: 'Preparing', OUT_FOR_DELIVERY: 'On the way',
  DELIVERED: 'Delivered', CANCELLED: 'Cancelled',
};
const deliverySteps = Object.keys(statusLabels).slice(0, 5);
const terminalOrder = order => order.status === 'DELIVERED' || order.status === 'CANCELLED';

function orderView(box, order) {
  box.replaceChildren(el('strong', '', statusLabels[order.status]),
    el('small', '', order.lines.map(line => line.quantity + ' × ' + line.name).join(', ') + ' · ' + rupee(order.total)));
  if (order.status === 'CANCELLED') return;
  const checkpoints = el('ol');
  const reached = new Set(order.timeline.map(step => step.status));
  for (const status of deliverySteps) {
    const step = el('li', reached.has(status) ? 'visited' : '', statusLabels[status]);
    if (status === order.status) step.setAttribute('aria-current', 'step');
    checkpoints.append(step);
  }
  box.append(checkpoints);
  if (!['OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.status)) {
    box.append(button('Cancel order', 'link', () => {
      if (ordersDialog.open) ordersDialog.close();
      chat({ message: 'cancel ' + order.orderId + ' order' }, 'Cancel order');
    }));
  }
}
function clearTrackingNote(entry) {
  clearTimeout(entry.noticeTimer);
  entry.noticeTimer = undefined;
  entry.box.querySelector('.tracking-note')?.remove();
}
function closeTrackingStream(entry) {
  entry.source?.close();
  entry.source = undefined;
  clearTrackingNote(entry);
}
function updateTracking(entry, order) {
  if (order.status === entry.order?.status) return;
  if (entry.order && (terminalOrder(entry.order) ||
      (order.status !== 'CANCELLED' && deliverySteps.indexOf(order.status) < deliverySteps.indexOf(entry.order.status)))) {
    return;
  }
  entry.order = order;
  orderView(entry.box, order);
  if (terminalOrder(order)) closeTrackingStream(entry);
}
function connectTracking(entry) {
  if (entry.source || terminalOrder(entry.order)) return;
  clearTrackingNote(entry);
  const source = new EventSource('/api/orders/' + encodeURIComponent(entry.order.orderId) + '/events');
  entry.source = source;
  source.addEventListener('open', () => {
    if (entry.source === source) clearTrackingNote(entry);
  });
  source.addEventListener('order', event => {
    if (entry.source === source) updateTracking(entry, JSON.parse(event.data));
  });
  source.addEventListener('error', () => {
    if (entry.source !== source) return;
    if (source.readyState === EventSource.CLOSED) {
      closeTrackingStream(entry);
      const note = el('div', 'tracking-note');
      note.append(el('small', '', 'Delivery updates paused.'),
        button('Retry tracking', 'link', () => connectTracking(entry)));
      entry.box.append(note);
      return;
    }
    // The server rotates healthy streams, so only show a notice for a longer gap.
    entry.noticeTimer ??= setTimeout(() => {
      const note = el('small', 'tracking-note', 'Reconnecting to delivery updates…');
      note.setAttribute('role', 'status');
      entry.box.append(note);
    }, 2500);
  });
}
function track(order) {
  let entry = state.orderStreams.get(order.orderId);
  if (!entry) {
    entry = { box: el('div', 'order-box') };
    state.orderStreams.set(order.orderId, entry);
    updateTracking(entry, order);
    append(entry.box);
  } else updateTracking(entry, order);
  connectTracking(entry);
  return entry.box;
}
async function restoreTracking() {
  const profile = state.profile;
  if (!profile) return;
  const { orders } = await request('/api/orders');
  if (state.profile !== profile) return;
  for (const order of orders.reverse()) {
    if (!terminalOrder(order)) track(order);
  }
}

const traces = {
  search_restaurants: 'Find restaurants', get_menu: 'Read menu', add_to_cart: 'Update cart',
  view_cart: 'Read cart', preview_order: 'Preview order', place_order: 'Place order',
  track_order: 'Track order', cancel_order: 'Cancel order',
};
const dishDietLabels = { jain: 'Jain-friendly', veg: 'Vegetarian', egg: 'Contains egg', nonveg: 'Non-vegetarian' };
function showResult(result, bubble) {
  bubble.textContent = result.text;
  state.lastReply = result.text;
  if (result.options?.length) {
    if (result.appliedFilters) {
      const filters = result.appliedFilters;
      const summary = el('div', 'fit-summary');
      summary.append(el('strong', '', 'Why these fit'));
      const labels = ['Up to ' + rupee(filters.budget) + ' with delivery'];
      if (filters.maxEtaMinutes !== undefined) labels.push('Within ' + filters.maxEtaMinutes + ' min');
      labels.push(...filters.diets.map(diet => diets[diet]));
      if (filters.excludeAllergens.length) labels.push('No declared ' + filters.excludeAllergens.join(', '));
      summary.append(el('span', '', labels.join(' · ')));
      append(summary);
    }
    const choices = el('div', 'options');
    for (const dish of result.options) {
      const option = button('', 'option', () => chat({ action: { type: 'select', dishId: dish.id } }, 'Add ' + dish.name));
      const info = el('span', 'option-info');
      info.append(el('strong', '', dish.name),
        el('small', '', dish.restaurantName + ' · ' + dish.etaMinutes + ' min'),
        el('small', '', dishDietLabels[dish.diet] + ' · ' + dish.spice));
      if (dish.allergens.length) info.append(el('small', 'option-allergens', 'Contains ' + dish.allergens.join(', ')));
      const price = el('span', 'option-price');
      const estimated = dish.estimatedDeliveredTotal !== undefined;
      price.append(el('strong', '', rupee(dish.estimatedDeliveredTotal ?? dish.price)),
        el('small', '', estimated ? 'Est. with delivery' : 'Per item'));
      if (dish.suggestedQuantity > 1 || dish.previousQuantity !== undefined) {
        price.append(el('small', '', dish.suggestedQuantity + (dish.suggestedQuantity === 1 ? ' portion' : ' portions')));
      }
      if (dish.previousQuantity !== undefined && dish.previousQuantity !== dish.suggestedQuantity) {
        price.append(el('small', '', 'Previously ' + dish.previousQuantity));
      }
      option.append(info, price);
      choices.append(option);
    }
    append(choices);
  }
  if (result.preview) cartView(result.preview);
  if (result.awaitingConfirmation) {
    const approval = el('div', 'approval');
    approval.append(button(result.confirmationStage === 'initial' ? 'Yes, review again' : 'Yes, place order', 'primary',
      () => chat({ message: 'yes' }, 'Yes')),
    button('Keep in cart', 'link', () => chat({ message: 'no' }, 'Keep it in my cart')));
    append(approval);
  }
  if (result.order) { track(result.order); if(groupPoll) { clearInterval(groupPoll);groupPoll=null; $('#group-owner-status').textContent='Invitation closed after checkout.'; } }
}
async function chat(body, summary = body.message) {
  if (state.busy) return;
  state.busy = true;
  send.disabled = true;
  for (const node of messages.querySelectorAll('.approval button,.options button')) node.disabled = true;
  append(el('div', 'bubble user', summary));
  const traceRow = el('div', 'trace-row');
  append(traceRow);
  let bubble;
  let result;
  const badges = new Map();
  try {
    await ensureSession();
    const response = await fetch('/api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error((await response.json()).message);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const packet = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const [event, data] = packet.split('\n');
        if (!data?.startsWith('data: ')) continue;
        const payload = JSON.parse(data.slice(6));
        if (event === 'event: tool') {
          let badge = badges.get(payload.name);
          if (!badge) {
            badge = el('span', 'trace trace-badge');
            badges.set(payload.name, badge);
            traceRow.append(badge);
          }
          badge.textContent = (payload.state === 'done' ? '✓ ' : payload.state === 'failed' ? '× ' : '… ') +
            (traces[payload.name] ?? payload.name);
          badge.classList.toggle('failed', payload.state === 'failed');
          badge.title = payload.name;
        } else if (event === 'event: text' || event === 'event: result') {
          if (!bubble) {
            bubble = el('div', 'bubble');
            append(bubble);
          }
          if (event === 'event: text') bubble.textContent += payload.delta;
          else result = payload;
        }
        messages.scrollTop = messages.scrollHeight;
      }
    }
    if (!result) throw new Error('The chat stream was interrupted. Review your cart or order history before retrying.');
  } catch (error) {
    append(el('div', 'bubble', error.message));
  } finally {
    if (!traceRow.childElementCount) traceRow.remove();
    try { await refreshCart(); } catch { /* Preserve the latest visible snapshot. */ }
    state.busy = false;
    send.disabled = false;
    if (result) showResult(result, bubble);
    input.focus({ preventScroll: true });
  }
}

function setMode(signup) {
  state.signup = signup;
  $('#account-title').textContent = signup ? 'Create a Twiggy account' : 'Sign in to Twiggy';
  $('#account-submit').textContent = signup ? 'Create account' : 'Sign in';
  $('#account-toggle').textContent = signup ? 'Already have an account?' : 'Create an account';
  $('#password').autocomplete = signup ? 'new-password' : 'current-password';
  $('#signup-fields').hidden = !signup;
  $('#account-error').textContent = '';
}
function clearConversation() {
  state.lastReply = null;
  globalThis.speechSynthesis?.cancel();
  for (const node of messages.querySelectorAll(':scope > :not(.welcome,.suggestions)')) node.remove();
  for (const entry of state.orderStreams.values()) closeTrackingStream(entry);
  state.orderStreams.clear();
}

$('#composer').addEventListener('submit', event => {
  event.preventDefault();
  const message = input.value.trim();
  if (!message || state.busy) return;
  input.value = '';
  chat({ message });
});
for (const prompt of document.querySelectorAll('[data-prompt]')) {
  prompt.addEventListener('click', () => chat({ message: prompt.dataset.prompt }));
}
for (const close of document.querySelectorAll('[data-close]')) close.addEventListener('click', () => close.closest('dialog').close());
$('#account').addEventListener('click', () => {
  if (state.profile) return showProfileDialog();
  setMode(false);
  accountDialog.showModal();
});
$('#location').addEventListener('click', showProfileDialog);
$('#edit-profile').addEventListener('click', showProfileDialog);
$('#account-toggle').addEventListener('click', () => setMode(!state.signup));
$('#demo').addEventListener('click', async () => {
  try { await ensureSession(); accountDialog.close(); }
  catch (error) { $('#account-error').textContent = error.message; }
});
$('#account-form').addEventListener('submit', async event => {
  event.preventDefault();
  const data = { email: $('#email').value, password: $('#password').value };
  if (state.signup) data.profile = profileValues(event.currentTarget);
  try {
    const result = await request('/api/auth/' + (state.signup ? 'signup' : 'login'), 'POST', data);
    state.profile = result.profile;
    showProfile();
    accountDialog.close();
    clearConversation();
    await Promise.allSettled([refreshCart(), restoreTracking()]);
  } catch (error) { $('#account-error').textContent = error.message; }
});
$('#profile-form').addEventListener('submit', async event => {
  event.preventDefault();
  const profile = profileValues(event.currentTarget);
  try {
    if (state.profile) state.profile = (await request('/api/profile', 'PUT', profile)).profile;
    else await ensureSession(profile);
    showProfile();
    await refreshCart();
    profileDialog.close();
  } catch (error) { $('#profile-error').textContent = error.message; }
});
$('#logout').addEventListener('click', async () => {
  try {
    await request('/api/auth/logout', 'POST');
    state.profile = null;
    watchSharedCart(false);
    clearConversation();
    showProfile();
    await refreshCart();
    profileDialog.close();
  } catch (error) { $('#profile-error').textContent = error.message; }
});
$('#orders').addEventListener('click', async () => {
  const history = $('#order-history');
  history.replaceChildren(el('p', '', 'Loading orders…'));
  ordersDialog.showModal();
  try {
    const orders = state.profile ? (await request('/api/orders')).orders : [];
    history.className = 'history';
    history.replaceChildren(...(orders.length ? orders.map(order => {
      const box = el('div', 'order-box');
      orderView(box, order);
      if (!terminalOrder(order)) box.append(button('Track order', 'link', () => {
        ordersDialog.close();
        const card = track(order);
        card.tabIndex = -1;
        card.focus();
      }));
      return box;
    }) : [el('p', '', 'You haven’t placed an order yet.')]));
  } catch (error) { history.textContent = error.message; }
});

mountVoice({input,record:$('#voice-record'),speak:$('#voice-speak'),language:$('#voice-language'),status:$('#voice-status'),getReply:()=>state.lastReply});
const groupDialog=$('#group-dialog');
const inviteFragment=new URLSearchParams(location.hash.slice(1)).get('group');
let groupPoll=null;
const groupError=message=>{$('#group-error').textContent=message??'';};
function watchSharedCart(active){
  clearInterval(groupPoll);groupPoll=null;
  $('#group-owner-status').textContent=active?'Invitation active · cart refreshes automatically.':'';
  if(active)groupPoll=setInterval(async()=>{if(!state.profile||state.busy)return;try{
    const status=await request('/api/group');cartView(await request('/api/cart'));
    if(!status.active)watchSharedCart(false);
  }catch{/* keep latest snapshot */}},5000);
}
function renderShared(data){
  const container=$('#group-content');
  const summary=el('div','shared-summary');
  summary.append(el('strong','',data.cart.city+' · Shared cart'),el('p','','Total '+rupee(data.cart.total)+' / '+rupee(data.cart.budget)));
  for(const line of data.cart.lines)summary.append(el('p','',line.quantity+' × '+line.name+' · '+rupee(line.lineTotal)));
  container.replaceChildren(summary);
  if(data.owner){container.append(el('p','','This is your invitation. Add items and check out in your main cart.'));return;}
  if(!data.cityMatches){container.append(el('p','','Your profile city must match '+data.cart.city+'. Edit your delivery preferences and reopen this invitation.'),button('Edit preferences','link',()=>{groupDialog.close();showProfileDialog();}));return;}
  const refresh=button('Refresh shared cart','link',()=>openGuest());container.append(refresh);
  if(!data.choices.length){container.append(el('p','','No compatible items fit the remaining shared budget.'));return;}
  const list=el('div','shared-choices');
  for(const d of data.choices){
    const item=el('div','shared-item');const info=el('div');
    info.append(el('strong','',d.name),el('small','',d.restaurantName+' · '+rupee(d.price)+' · '+d.etaMinutes+' min'),el('small','',dishDietLabels[d.diet]+(d.allergens.length?' · Contains '+d.allergens.join(', '):'')));
    const select=el('select','group-qty');select.setAttribute('aria-label','Quantity of '+d.name);
    for(let n=1;n<=5;n++){const opt=el('option','',String(n));opt.value=n;select.append(opt);}
    const add=button('Add','primary',async()=>{add.disabled=true;groupError('');try{
      renderShared(await request('/api/group/add','POST',{invite:inviteFragment,dishId:d.id,quantity:Number(select.value)}));
    }catch(e){groupError(e.message);add.disabled=false;}});
    item.append(info,select,add);list.append(item);
  }
  container.append(list);
}
async function openGuest(){
  if(!groupDialog.open)groupDialog.showModal();groupError('');
  $('#group-controls').hidden=true;$('#group-link-label').hidden=true;$('#group-copy').hidden=true;
  $('#group-explanation').textContent='You are joining a shared cart. Contributions use your saved preferences; the host approves checkout.';
  try{await ensureSession();renderShared(await request('/api/group/join','POST',{invite:inviteFragment}));}
  catch(error){groupError(error.message);}
}
$('#group-open').addEventListener('click',async()=>{
  if(inviteFragment)return openGuest();
  groupDialog.showModal();groupError('');
  try{await ensureSession();const status=await request('/api/group');watchSharedCart(status.active);
    $('#group-close').hidden=!status.active;
    $('#group-content').textContent=status.active?'An invitation is active. Creating a new one invalidates the old link.':'';
  }catch(e){groupError(e.message);}
});
$('#group-create').addEventListener('click',async()=>{
  try{const result=await request('/api/group/create','POST',{});const url=new URL(location.origin);url.hash='group='+result.invite;
    $('#group-link').value=url.href;$('#group-link-label').hidden=false;$('#group-copy').hidden=false;$('#group-close').hidden=false;
    $('#group-content').textContent='Invitation expires in 24 hours or when you place the order.';watchSharedCart(true);
  }catch(e){groupError(e.message);}
});
$('#group-copy').addEventListener('click',async()=>{
  try{await navigator.clipboard.writeText($('#group-link').value);groupError('Invitation copied.');}
  catch{ $('#group-link').select();groupError('Select and copy the link manually.'); }
});
$('#group-close').addEventListener('click',async()=>{
  try{await request('/api/group/close','POST',{});watchSharedCart(false);$('#group-close').hidden=true;$('#group-link-label').hidden=true;$('#group-copy').hidden=true;$('#group-content').textContent='Invitation closed.';}
  catch(e){groupError(e.message);}
});

const choiceLoad = request('/api/cities').then(result => {
  state.cities = result.cities;
  for (const select of document.querySelectorAll('.city-select')) {
    select.replaceChildren(...state.cities.map(city => el('option', '', city.name)));
    select.addEventListener('change', () => {
      const city = state.cities.find(row => row.name === select.value);
      if (select.form === $('#profile-form')) select.form.elements.address.value = city.area + ' · Demo address';
    });
  }
});
const identityLoad = request('/api/profile').then(result => { state.profile = result.profile; });
await Promise.allSettled([choiceLoad, identityLoad]);
showProfile();
await Promise.allSettled([refreshCart(), restoreTracking()]);

if(inviteFragment){$('#group-open').textContent='Open shared cart';await openGuest();}else if(state.profile){try{watchSharedCart((await request('/api/group')).active);}catch{}}
