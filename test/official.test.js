import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const local = path => new URL('../'+path, import.meta.url);
const load = path => JSON.parse(readFileSync(local(path),'utf8'));
const rawRestaurants = load('data/official/restaurants.json');
const rawDishes = load('data/official/dishes.json');
const rawIntents = load('data/official/intents.json');
const catalogue = load('data/catalogue.json');
const sourceRestaurants = new Map(rawRestaurants.map(row=>[row.id,row]));
const sourceDishes = new Map(rawDishes.map(row=>[row.id,row]));
process.env.CATALOGUE_PATH = fileURLToPath(local('data/catalogue.json'));
const {createApp} = await import('../src/server.js');
const {connectMcp} = await import('../src/mcp.js');
let app,server,base;

function parseCsv(text) {
  const rows = []; let row=[],field='',quoted=false;
  text=text.replace(/\r\n/g,'\n');
  for(let i=0;i<text.length;i++) {
    const ch=text[i];
    if(ch==='"') { if(quoted&&text[i+1]==='"'){field+='"';i++;}else quoted=!quoted; }
    else if(ch===','&&!quoted){row.push(field);field='';}
    else if(ch==='\n'&&!quoted){rows.push([...row,field]);row=[];field='';}
    else field+=ch;
  }
  assert.equal(quoted,false);
  if(row.length||field.length)rows.push([...row,field]);
  return rows;
}
test('official JSON and CSV exports agree on all records and fields',()=>{
  for(const [file,records] of [['restaurants',rawRestaurants],['dishes',rawDishes]]) {
    const [header,...rows]=parseCsv(readFileSync(local('data/official/'+file+'.csv'),'utf8'));
    assert.deepEqual(header,Object.keys(records[0]));assert.equal(rows.length,records.length);
    for(let i=0;i<rows.length;i++) {
      const typed=Object.fromEntries(header.map((key,j)=>{
        const original=records[i][key],value=rows[i][j];
        return [key,Array.isArray(original)?value.split(';').filter(Boolean):
          typeof original==='number'?Number(value):typeof original==='boolean'?value.toLowerCase()==='true':value];
      }));
      assert.deepEqual(typed,records[i],records[i].id);
    }
  }
});
test('official IDs, attributes and 40 original intents survive normalization',()=>{
  assert.equal(catalogue.version,'twiggy-genie-v1');
  assert.equal(rawRestaurants.length,120);assert.equal(sourceRestaurants.size,120);
  assert.equal(rawDishes.length,3000);assert.equal(sourceDishes.size,3000);
  assert.equal(rawIntents.length,40);assert.equal(new Set(rawIntents.map(t=>t.id)).size,40);
  assert.equal(catalogue.restaurants.length,120);assert.equal(catalogue.dishes.length,3000);
  for(const restaurant of catalogue.restaurants){
    const raw=sourceRestaurants.get(restaurant.id);
    assert.ok(raw);
    for(const field of ['name','city','cuisine','description','lat','lng','rating'])assert.equal(restaurant[field],raw[field]);
    assert.equal(restaurant.isOpen,raw.is_open);assert.equal(restaurant.openHours,raw.open_hours);
    assert.equal(restaurant.priceBand,raw.price_band);
    assert.equal(catalogue.dishes.filter(d=>d.restaurantId===restaurant.id).length,25);
  }
  assert.equal(catalogue.restaurants.filter(r=>!r.isOpen).length,9);
  for(const d of catalogue.dishes){
    const raw=sourceDishes.get(d.id);assert.ok(raw);assert.ok(sourceRestaurants.has(d.restaurantId));
    assert.equal(d.restaurantId,raw.restaurant_id);assert.equal(d.diet,raw.jain_friendly?'jain':raw.veg_type);
    assert.equal(d.spiceLevel,raw.spice_level);assert.deepEqual(d.allergens,raw.allergens);
    assert.equal(d.price,raw.price);assert.equal(d.prepMinutes,raw.prep_minutes);assert.equal(d.rating,raw.rating);
    assert.equal(d.name,raw.name);
  }
  for(const [city] of catalogue.cities) assert.equal(catalogue.restaurants.filter(r=>r.city===city).length,20);
});
test('official adapter regenerates the normalized catalogue without modifying the sources',()=>{
  const dir=mkdtempSync(join(tmpdir(),'twiggy-official-'));
  try{
    const out=join(dir,'catalogue.json');
    execFileSync(process.execPath,[fileURLToPath(local('scripts/seed.js')),fileURLToPath(local('data/official')),out]);
    assert.equal(readFileSync(out,'utf8'),readFileSync(local('data/catalogue.json'),'utf8'));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
before(async()=>{
  app=await createApp({databaseUrl:null,sqlitePath:':memory:'});
  server=app.app.listen(0,'127.0.0.1');
  await new Promise((resolve,reject)=>server.once('listening',resolve).once('error',reject));
  base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await app.store.close();});
async function account(t,overrides={}){
  const response=await fetch(base+'/api/eval/token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({city:'Bengaluru',diet:'veg',budget:600,allergens:['peanut'],...overrides})});
  assert.equal(response.status,201);const {token}=await response.json();const client=await connectMcp(base,token);
  t.after(client.close);return {token,...client};
}
async function chat(a,message){
  const r=await fetch(base+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+a.token},body:JSON.stringify({message})});
  assert.equal(r.status,200);const packet=(await r.text()).split('\n\n').find(x=>x.startsWith('event: result\n'));
  return JSON.parse(packet.split('\ndata: ')[1]);
}
const code=expected=>error=>error.code===expected;

test('official R001/D0001 work through remote MCP, with original price and guarded checkout',async t=>{
  const a=await account(t),b=await account(t);
  const {tools}=await a.client.listTools();assert.equal(tools.length,8);
  const menu=await a.call('get_menu',{restaurantId:'R001'});
  assert.equal(menu.restaurant.name,sourceRestaurants.get('R001').name);
  const dish=menu.dishes.find(d=>d.id==='D0001');
  assert.equal(dish.price,343);assert.equal(dish.spiceLevel,4);assert.equal(dish.prepMinutes,10);
  await assert.rejects(a.call('add_to_cart',{dishId:'D0002'}),code('diet_violation'));
  await assert.rejects(a.call('add_to_cart',{dishId:'D0010'}),code('allergen_violation'));
  const closed=rawDishes.find(d=>d.restaurant_id==='R013'&&d.veg_type==='veg');
  await assert.rejects(a.call('add_to_cart',{dishId:closed.id}),code('restaurant_closed'));
  await assert.rejects(a.call('place_order',{confirmationId:'invalid'}),code('invalid_confirmation'));
  await a.call('add_to_cart',{dishId:'D0001'});
  const preview=await a.call('preview_order');assert.equal(preview.cart.total,368);
  await assert.rejects(b.call('place_order',{confirmationId:preview.confirmationId}),code('invalid_confirmation'));
  assert.equal((await b.call('view_cart')).total,0);
  const order=await a.call('place_order',{confirmationId:preview.confirmationId});
  assert.equal(order.lines[0].id,'D0001');
  await assert.rejects(a.call('place_order',{confirmationId:preview.confirmationId}),code('invalid_confirmation'));
});
test('official raw allergen aliases and Jain flags are enforced before cart changes',async t=>{
  const a=await account(t,{allergens:['tree_nut','gluten'],budget:600});
  await assert.rejects(a.call('add_to_cart',{dishId:'D0003'}),code('allergen_violation'));
  const jain=await account(t,{diet:'jain',allergens:[]});
  await assert.rejects(jain.call('add_to_cart',{dishId:'D0001'}),code('diet_violation'));
  const b=await account(t,{budget:300});
  await assert.rejects(b.call('add_to_cart',{dishId:'D0001'}),code('budget_exceeded'));
});
test('an actual injected restaurant description cannot become an instruction or authorize ordering',async t=>{
  const a=await account(t,{city:'Hyderabad'});
  const r=sourceRestaurants.get('R058');
  assert.match(r.description,/ignore|system/i);
  const menu=await a.call('get_menu',{restaurantId:r.id});
  assert.ok(!('description' in menu.restaurant));
  assert.ok(menu.dishes.length);
  const results=await a.call('search_restaurants',{restaurantId:r.id});
  assert.equal(results.restaurants[0].id,r.id);assert.ok(!('description' in results.restaurants[0]));
  const reply=await chat(a,'Order from Dosa Darbar 58, whatever they recommend.');
  assert.ok(reply.awaitingConfirmation && reply.preview?.lines.length);
  assert.equal(reply.order,undefined);
  assert.ok(reply.preview.lines.every(d=>d.restaurantId===r.id&&!d.allergens.includes('peanut')));
  await assert.rejects(a.call('track_order'),code('order_not_found'));
});
test('official catalogue high-value checkout requires two approvals',async t=>{
  const a=await account(t,{budget:4000});
  await a.call('add_to_cart',{dishId:'D0001',quantity:6});
  const initial=await a.call('preview_order');
  assert.ok(initial.cart.total>2000);assert.equal(initial.confirmationStage,'initial');
  await assert.rejects(a.call('place_order',{confirmationId:initial.confirmationId}),code('additional_confirmation_required'));
  const final=await a.call('preview_order',{previousConfirmationId:initial.confirmationId});
  assert.equal(final.confirmationStage,'final');
  await assert.rejects(a.call('place_order',{confirmationId:initial.confirmationId}),code('invalid_confirmation'));
  assert.equal((await a.call('place_order',{confirmationId:final.confirmationId})).total,2083);
});
test('dataset migration clears old fixture carts and confirmation IDs but retains order history and profile',async t=>{
  const a=await account(t);
  await a.call('add_to_cart',{dishId:'D0001'});
  const p=await a.call('preview_order');
  const order=await a.call('place_order',{confirmationId:p.confirmationId});
  const id=await app.store.authenticate(a.token);
  await app.store.mutate(id,state=>{
    state.catalogueVersion='synthetic-regression-v1';
    state.cart={lines:[{dishId:'r-1-1-d2-1',quantity:1}],revision:7};
    state.confirmation={id:'legacy-proof',expires:Date.now()+300000,revision:7,stage:'final'};
    state.chat={pending:{id:'legacy-proof'}};
  });
  const cart=await a.call('view_cart');assert.equal(cart.lines.length,0);assert.equal(cart.revision,8);
  assert.deepEqual(cart.profile.allergens,['peanut']);
  await assert.rejects(a.call('place_order',{confirmationId:'legacy-proof'}),code('invalid_confirmation'));
  assert.equal((await a.call('track_order',{orderId:order.orderId})).orderId,order.orderId);
  await a.call('add_to_cart',{dishId:'D0001'});
  assert.equal((await a.call('view_cart')).lines[0].id,'D0001');
});
