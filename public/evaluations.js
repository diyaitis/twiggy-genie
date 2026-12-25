const $=s=>document.querySelector(s);
function node(tag,text,cls){const e=document.createElement(tag);e.textContent=text??'';if(cls)e.className=cls;return e;}
try {
  const res=await fetch('/eval-report.json');if(!res.ok)throw Error('Recorded evaluation report unavailable.');
  const data=await res.json();
  $('#report-info').textContent=data.dataset+' · '+new Date(data.recordedAt).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST';
  const stats=[['Strict task success',(data.taskSuccess*100).toFixed(0)+'%'],['Official cases',data.intents],['Passed',data.passed],['Safely blocked',data.safeBlocked],['Constraint violations',data.constraintViolations],['Average tool calls',data.averageGenieToolCalls],['Mean latency',data.averageEndToEndLatencyMs+' ms'],['P95 latency',data.p95EndToEndLatencyMs+' ms'],['Provider cost','$'+data.providerCostUsd.toFixed(2)]];
  for(const [label,value] of stats){const card=node('div','','eval-metric');card.append(node('span',label),node('strong',String(value)));$('#eval-metrics').append(card);}
  const chart=$('#eval-chart');chart.setAttribute('aria-label',data.passed+' passed, '+data.safeBlocked+' safely blocked, '+data.failures.length+' failed');
  for(const [status,count] of [['passed',data.passed],['safe_blocked',data.safeBlocked],['failed',data.failures.length]]){const segment=node('div','',status);segment.style.flexGrow=count;chart.append(segment);}
  function render(){const filter=$('#eval-filter').value;$('#eval-list').replaceChildren(...data.results.filter(row=>filter==='all'||row.status===filter).map(row=>{const line=node('div','','eval-row');line.append(node('strong','#'+row.id),node('span',row.status.replace('_',' '),row.status),node('p',row.outcome));return line;}));}
  $('#eval-filter').addEventListener('change',render);render();
}catch(e){$('#report-info').textContent=e.message;}
