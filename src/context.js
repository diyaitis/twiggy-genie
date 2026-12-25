import { cities } from './catalogue.js';
const themes = {
  breakfast: /idli|dosa|poha|upma|paratha|puri|toast|sandwich|omelette/i,
  lunch: /thali|biryani|rice|dal|roti|paneer|curry/i,
  snack: /samosa|chaat|momo|pakora|sandwich|roll|vada|pav|dessert/i,
  dinner: /thali|biryani|curry|paneer|noodles|rice|pizza|roti/i,
  warm: /soup|rasam|dal|curry|noodles|momo|chai|biryani|pakora/i,
  cool: /lassi|juice|salad|raita|ice cream|kulfi|curd|smoothie|dessert/i,
};
export function mealPeriod(now=Date.now()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',hourCycle:'h23'}).format(new Date(now)));
  return hour>=5&&hour<11?'breakfast':hour>=11&&hour<15?'lunch':hour>=15&&hour<18?'snack':'dinner';
}
const cache=new Map();
const rainy=code=>[51,53,55,56,57,61,63,65,66,67,80,81,82,95,96,99].includes(code);
export async function getCityWeather(city, {fetcher=fetch, now=Date.now()}={}) {
  const point=cities.find(c=>c.name===city);
  if(!point)return null;
  const cached=cache.get(city);
  if(fetcher===fetch&&cached?.expires>now)return cached.value;
  try{
    const url=new URL('https://api.open-meteo.com/v1/forecast');
    url.search=new URLSearchParams({latitude:String(point.lat),longitude:String(point.lng),current:'temperature_2m,weather_code',timezone:'Asia/Kolkata'});
    const res=await fetcher(url,{signal:AbortSignal.timeout(3500)});
    if(!res.ok)return null;
    const {current,current_units}=await res.json();
    if(!Number.isFinite(current?.temperature_2m)||!Number.isInteger(current.weather_code)||typeof current.time!=='string'||current_units?.temperature_2m!=='°C')return null;
    const value={temperature:current.temperature_2m,code:current.weather_code,observedAt:current.time,
      label:rainy(current.weather_code)?'rainy':current.temperature_2m>=30?'hot':current.temperature_2m<=20?'cool':'mild',
      source:'Open-Meteo',city};
    if(fetcher===fetch)cache.set(city,{expires:now+600000,value});
    return value;
  }catch{return null;}
}
export function rankForContext(choices, period, weather) {
  const meal=themes[period], weatherTheme=weather?.label==='rainy'||weather?.label==='cool'?themes.warm:weather?.label==='hot'?themes.cool:null;
  const score=d=>(meal?.test(d.name)?2:0)+(weatherTheme?.test(d.name)?3:0);
  return [...choices].sort((a,b)=>score(b)-score(a)||b.rating-a.rating||a.etaMinutes-b.etaMinutes);
}
