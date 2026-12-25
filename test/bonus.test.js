import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import {fileURLToPath} from 'node:url';
process.env.CATALOGUE_PATH=fileURLToPath(new URL('../data/catalogue.json',import.meta.url));
const {createApp}=await import('../src/server.js');
const {connectMcp}=await import('../src/mcp.js');
const {getCityWeather,mealPeriod}=await import('../src/context.js');
const {mountVoice}=await import('../public/voice.js');
let app,server,base,now=Date.now(),weatherFails=false;
const fakeWeather=async url=>{assert.equal(url.hostname,'api.open-meteo.com');assert.equal(url.searchParams.get('current'),'temperature_2m,weather_code');if(weatherFails)throw Error('unavailable');return{ok:true,json:async()=>({current:{temperature_2m:19,weather_code:63,time:'2026-12-25T15:00'},current_units:{temperature_2m:'°C'}})}};
before(async()=>{app=await createApp({databaseUrl:null,sqlitePath:':memory:',clock:()=>now,contextOptions:{fetcher:fakeWeather,now:()=>Date.parse('2026-12-25T03:00:00Z')}});server=app.app.listen(0,'127.0.0.1');await new Promise((resolve,reject)=>server.once('listening',resolve).once('error',reject));base='http://127.0.0.1:'+server.address().port;});
after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await app.store.close();});
async function request(token,path,body,method=body===undefined?'GET':'POST'){const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,data:await r.json()};}
async function user(t,overrides={}){const r=await request(null,'/api/eval/token',{city:'Bengaluru',diet:'veg',allergens:['peanut'],budget:1000,...overrides});assert.equal(r.status,201);const m=await connectMcp(base,r.data.token);t.after(m.close);return{...m,token:r.data.token};}
async function chat(a,message){const r=await fetch(base+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+a.token},body:JSON.stringify({message})});assert.equal(r.status,200);return JSON.parse((await r.text()).split('\n\n').find(s=>s.startsWith('event: result\n')).split('\ndata: ')[1]);}
const code=expected=>e=>e.code===expected;
test('meal period uses India time, context ranking preserves profiles, no auto-order',async t=>{
 assert.equal(mealPeriod(Date.parse('2026-12-25T03:00:00Z')),'breakfast');
 assert.equal(mealPeriod(Date.parse('2026-12-25T07:00:00Z')),'lunch');
 const a=await user(t,{budget:300});const r=await chat(a,'Suggest a meal based on the time of day.');
 assert.equal(r.context.period,'breakfast');assert.ok(r.options.length);assert.ok(r.options.every(d=>d.vegetarian&&!d.allergens.includes('peanut')&&d.estimatedDeliveredTotal<=300));assert.ok(!r.order);assert.equal((await a.call('view_cart')).lines.length,0);
});
test('weather context validates external observation and falls back honestly',async t=>{
 const a=await user(t,{budget:300});const r=await chat(a,'Suggest a meal based on the weather.');
 assert.equal(r.context.weather.label,'rainy');assert.equal(r.context.weather.source,'Open-Meteo');assert.ok(r.options.length);assert.ok(r.options.every(d=>d.vegetarian&&!d.allergens.includes('peanut')&&d.estimatedDeliveredTotal<=300));
 weatherFails=true;try{const b=await user(t);const fallback=await chat(b,'Suggest a meal based on the weather.');assert.equal(fallback.context.weather,null);assert.match(fallback.text,/unavailable/i);assert.ok(fallback.options.length);}finally{weatherFails=false;}
});
test('malformed weather responses are never reported as observations',async()=>{assert.equal(await getCityWeather('Bengaluru',{fetcher:async()=>({ok:true,json:async()=>({current:{temperature_2m:'hot'}})})}),null);});
test('group contribution is isolated, invalidates the host preview, and host alone can place',async t=>{
 const host=await user(t,{budget:1000,address:'Private Host Address'}), guest=await user(t,{budget:500});
 await host.call('add_to_cart',{dishId:'D0001'});const preview=await host.call('preview_order');
 const c=await request(host.token,'/api/group/create',{});assert.equal(c.status,201);const invite=c.data.invite;
 const v=await request(guest.token,'/api/group/join',{invite});assert.equal(v.status,200);assert.ok(!JSON.stringify(v.data).includes('Private Host Address'));assert.ok(!('profile'in v.data.cart));assert.ok(v.data.choices.length);
 const add=await request(guest.token,'/api/group/add',{invite,dishId:'D0001',quantity:1});assert.equal(add.status,200);assert.equal(add.data.cart.total,711);assert.equal((await guest.call('view_cart')).total,0);
 await assert.rejects(host.call('place_order',{confirmationId:preview.confirmationId}),code('invalid_confirmation'));
 const p=await host.call('preview_order');await assert.rejects(guest.call('place_order',{confirmationId:p.confirmationId}),code('invalid_confirmation'));
 const order=await host.call('place_order',{confirmationId:p.confirmationId});assert.equal(order.total,711);
 const expired=await request(guest.token,'/api/group/join',{invite});assert.equal(expired.status,404);
});
test('shared guest and host diet, allergy and combined budget cannot be bypassed',async t=>{
 const host=await user(t,{budget:700}), guest=await user(t,{diet:'jain',budget:500});
 const {data:{invite}}=await request(host.token,'/api/group/create',{});
 const bad=await request(guest.token,'/api/group/add',{invite,dishId:'D0001',quantity:1});assert.equal(bad.data.code,'diet_violation');
 const another=await user(t,{diet:'nonveg',allergens:[]});const allergen=await request(another.token,'/api/group/add',{invite,dishId:'D0010',quantity:1});assert.equal(allergen.data.code,'allergen_violation');
 const good=await request(another.token,'/api/group/add',{invite,dishId:'D0001',quantity:1});assert.equal(good.status,200);
 const over=await request(another.token,'/api/group/add',{invite,dishId:'D0001',quantity:1});assert.equal(over.data.code,'budget_exceeded');assert.equal((await host.call('view_cart')).total,368);
});
test('shared link rotation, closure, expiry, invalid token, wrong city and unauthenticated guest',async t=>{
 const h=await user(t),g=await user(t,{city:'Delhi'});const {data:{invite:a}}=await request(h.token,'/api/group/create',{});const {data:{invite:b}}=await request(h.token,'/api/group/create',{});
 assert.equal((await request(g.token,'/api/group/join',{invite:a})).status,404);
 assert.equal((await request(g.token,'/api/group/join',{invite:b})).data.cityMatches,false);
 assert.equal((await request(g.token,'/api/group/add',{invite:b,dishId:'D0001',quantity:1})).data.code,'group_city');
 assert.equal((await request(null,'/api/group/join',{invite:b})).status,401);
 await request(h.token,'/api/group/close',{});assert.equal((await request(g.token,'/api/group/join',{invite:b})).status,404);
 const {data:{invite:c}}=await request(h.token,'/api/group/create',{});now+=86400001;assert.equal((await request(g.token,'/api/group/join',{invite:c})).status,404);
});
test('simultaneous guest edits enforce shared budget atomically',async t=>{
 const h=await user(t,{budget:500}),a=await user(t),b=await user(t);const {data:{invite}}=await request(h.token,'/api/group/create',{});
 const results=await Promise.all([a,b].map(g=>request(g.token,'/api/group/add',{invite,dishId:'D0001',quantity:1})));
 assert.equal(results.filter(x=>x.status===200).length,1);assert.equal((await h.call('view_cart')).total,368);
});
test('voice adapter only populates editable input; read reply uses selected language',()=>{
 class Element{constructor(){this.handlers={};this.value='en-IN';}addEventListener(name,fn){this.handlers[name]=fn;}setAttribute(){}focus(){}click(){this.handlers.click();}}
 let rec,spoken;class Recognition{constructor(){rec=this;}start(){}stop(){this.onend();}}
 const browser={SpeechRecognition:Recognition,SpeechSynthesisUtterance:class{constructor(text){this.text=text;}},speechSynthesis:{cancel(){},speak(value){spoken=value;}}};
 const input=new Element(),record=new Element(),speak=new Element(),language=new Element(),status=new Element();
 mountVoice({input,record,speak,language,status,getReply:()=> 'Order preview: say yes after review.',browser});
 record.click();rec.onresult({results:[[{transcript:'mujhe dosa chahiye'}]]});assert.equal(input.value,'mujhe dosa chahiye');assert.match(status.textContent,/Review/);rec.onend();language.value='hi-IN';speak.click();assert.equal(spoken.lang,'hi-IN');assert.match(spoken.text,/preview/);
});
test('explicit different dish suggestion preserves quantity, allergies, and budget',async t=>{
 const a=await user(t,{budget:350});const initial=await chat(a,'Find chicken biryani under ₹350');assert.ok(!initial.order);const response=await chat(a,'something else');assert.ok(response.options?.length);assert.ok(response.options.every(d=>d.vegetarian&&!d.allergens.includes('peanut')&&d.estimatedDeliveredTotal<350));
});
