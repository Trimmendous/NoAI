import { icon } from './ui.js';
import { renderUsageChart } from './usage-chart.js';
import { renderOutcomesChart } from './outcomes-chart.js';
import { element } from './dom.js';
import { streakCard } from './streak.js';
import { renderSubagents } from './subagents.js';
import { normalizeMetrics, summarizeMetrics, summarizeJobRuns, quotaSummary, periodStart } from '../core/metrics.js';
import { getHarness } from '../core/catalog.js';
import { timeFrame } from './insights.js';
import { pageOf, pager } from './pager.js';
import { formatCost, setPriceSource, loadPrices, knownPrices, costValue, costNote, costTitle, unpricedNote, groupCostText } from '../core/pricing.js';
import { renderCostDonut } from './cost-donut.js';
const $ = selector=>document.querySelector(selector);
const number = value=>value.toLocaleString();
export function initActivityMetrics({fetchMetrics, fetchJobRuns, native, getUsage = () => [], onFilters = () => {}, fetchPrices = null}) {
  // Prices for estimated cost, shared with Insights (pricing.js).
  if(fetchPrices)setPriceSource(fetchPrices);
  let savedCost={harness:'',model:''};
  try{savedCost={...savedCost,...JSON.parse(localStorage.getItem('noai.metrics-cost')||'{}')};}catch{/* storage unavailable */}
  let rows=[],jobRuns=[],jobError='',loading=false,hasData=!native,updated='',sourceNote='';
  // The two tables at the end page through their rows; a new filter starts them at page 1.
  const DAILY_PAGE=14,BREAKDOWN_PAGE=10;
  let dailyPage=0,breakdownPage=0,pageKey='';
  const harness=$('#metrics-harness'),model=$('#metrics-model'),metric=$('#metrics-value'),style=$('#metrics-style');
  // The one period for the whole Dashboard: a segmented control at the top.
  const periodInputs=[...document.querySelectorAll('input[name="metrics-range"]')];
  const range={get value(){return periodInputs.find(input=>input.checked)?.value || '7d';}};
  try{const value=localStorage.getItem('noai.metrics-range');const input=periodInputs.find(item=>item.value===value);if(input)input.checked=true;}catch{/* storage unavailable */}
  // Custom: two dates, remembered too. Defaults to the last 7 days.
  const fromInput=$('#metrics-from'),toInput=$('#metrics-to');
  const isoDay=seconds=>{const d=new Date(seconds*1000);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
  try{const saved=JSON.parse(localStorage.getItem('noai.metrics-custom')||'null');if(saved?.from&&saved?.to){fromInput.value=saved.from;toInput.value=saved.to;}}catch{/* storage unavailable */}
  if(!fromInput.value||!toInput.value){toInput.value=isoDay(Date.now()/1000);fromInput.value=isoDay(Date.now()/1000-6*86400);}
  /** The chosen time frame: filters for the summaries and its exact `since`…`until`. */
  function frame() {
    const now=Date.now()/1000, choice=range.value;
    $('#metrics-custom').hidden=choice!=='custom';
    if(choice==='custom'){
      const span=timeFrame('custom',now,{from:fromInput.value,to:toInput.value});
      if(span) return {choice,since:span[0],until:span[1],filters:{range:'all',from:span[0],until:span[1]},label:`${new Date(span[0]*1000).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'})} – ${new Date(span[1]*1000).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'})}`};
    }
    const preset=choice==='custom'?'7d':choice;
    return {choice:preset,since:periodStart(preset,now),until:null,filters:{range:preset},label:{'24h':'Last 24 hours','7d':'Last 7 days','30d':'Last 30 days','90d':'Last 90 days',all:'All time'}[preset]};
  }
  // The chart types are remembered on this device too.
  const saved=['metrics-style','metrics-outcomes-style'];
  for(const id of saved){try{const value=localStorage.getItem(`noai.${id}`);const node=$(`#${id}`);if(value&&[...node.options].some(option=>option.value===value))node.value=value;}catch{/* storage unavailable */}}
  function status(){ $('#metrics-status').textContent=[updated,quotaSummary(getUsage())].filter(Boolean).join(' · ')+(sourceNote?` · ${sourceNote}`:''); }
  function options() {
    const selectedHarness=harness.value,selectedModel=model.value;
    const harnesses=[...new Set(rows.map(row=>row.harness))].sort();
    harness.replaceChildren(new Option('All harnesses',''),...harnesses.map(id=>new Option(getHarness(id)?.label || id,id)));
    harness.value=harnesses.includes(selectedHarness)?selectedHarness:'';
    const models=[...new Set(rows.filter(row=>!harness.value || row.harness===harness.value).map(row=>row.model || '__default__'))].sort();
    model.replaceChildren(new Option('All models',''),...models.map(id=>new Option(id==='__default__'?'Harness default / not reported':id,id)));
    model.value=models.includes(selectedModel)?selectedModel:'';
    // The cost split has its own harness and model, remembered on this device.
    const costHarness=$('#metrics-cost-harness'),costModel=$('#metrics-cost-model');
    if(costHarness&&costModel){
      const keepHarness=costHarness.value||savedCost.harness,keepModel=costModel.value||savedCost.model;
      costHarness.replaceChildren(new Option('All harnesses',''),...harnesses.map(id=>new Option(getHarness(id)?.label || id,id)));
      costHarness.value=harnesses.includes(keepHarness)?keepHarness:'';
      const costModels=[...new Set(rows.filter(row=>!costHarness.value || row.harness===costHarness.value).map(row=>row.model || '__default__'))].sort();
      costModel.replaceChildren(new Option('All models',''),...costModels.map(id=>new Option(id==='__default__'?'Harness default / not reported':id,id)));
      costModel.value=costModels.includes(keepModel)?keepModel:'';
    }
  }
  // A table's pager sits right after it; replaced (or removed) on each render.
  function placePager(wrap,id,nav){
    document.getElementById(id)?.remove();
    if(!nav||!wrap)return;
    nav.id=id;nav.classList.add('metrics-pager');wrap.after(nav);
  }
  const groupCost=groupCostText;

  function render() {
    for(const node of document.querySelectorAll('#view-home .metrics-totals, #view-home .metrics-insights, #view-home .metrics-job-summary, #view-home .metrics-figure, #view-home .metrics-tools-section, #view-home .metrics-subagents, #view-home .metrics-daily-section, #view-home .metrics-table-wrap'))node.hidden=!hasData;
    const span=frame();
    const filters={harness:harness.value,model:model.value,...span.filters};
    onFilters({harness:harness.value,since:span.since,until:span.until});
    const report=summarizeMetrics(rows,filters,span.until ?? Date.now()/1000,knownPrices());
    const jobs=summarizeJobRuns(jobRuns,filters);
    $('#metrics-job-summary').textContent=jobError || `${jobs.total} Noai occurrences across ${jobs.jobs} jobs · ${jobs.completed} succeeded · ${jobs.failed} failed · ${jobs.waiting} waiting · ${jobs.running} running · ${jobs.other} other. Selected by start time; each occurrence counted once, including its resumes.`;
    // The time frame's tiles, then the streak on its own: it counts days up to today whatever the time frame.
    const totals=$('#metrics-totals');
    const periodGroup=element('section','metrics-totals-group'),streakGroup=element('section','metrics-totals-group is-streak');
    const cards=element('div','metrics-totals-grid');
    periodGroup.append(element('h3','metrics-totals-caption',span.label),cards);
    periodGroup.setAttribute('aria-label',`Totals for ${span.label.toLowerCase()}`);
    const compactNumber=value=>Intl.NumberFormat(undefined,{notation:'compact',maximumFractionDigits:1}).format(value);
    for(const [label,value,note,kind,color,title] of [
      ['Tokens',report.usageReports?compactNumber(report.tokens):'—',report.usageReports?`${compactNumber(report.input)} in · ${compactNumber(report.output)} out`:'Waiting for CLI usage data','bolt','var(--tile-home)',report.usageReports?`${number(report.tokens)} reported tokens`:''],
      ['Cache hits',report.cacheRate===null?'—':`${(report.cacheRate*100).toFixed(1)}%`,'Cached reads ÷ all input','stack','var(--tile-chat)',''],
      ['Cost',costValue(report),costNote(report),'coin','var(--tile-accounts)',costTitle(report)],
      ['Sessions',number(report.runs),'Agent sessions and Noai runs','chat','var(--tile-jobs)','']
    ]) {const card=element('div','ui-filter ui-stat metrics-stat');card.style.setProperty('--filter',color);const top=element('span','ui-filter-top'),mark=element('span','ui-filter-icon');mark.append(icon(kind));const strong=element('strong','metrics-stat-value',value);if(title)strong.title=title;top.append(mark,strong);card.append(top,element('span','ui-filter-label metric-label',label),element('small','',note));cards.append(card);}
    streakGroup.setAttribute('aria-label','Streak, not affected by the time frame');
    streakGroup.append(element('h3','metrics-totals-caption','Ongoing · any time frame'),streakCard(rows.filter(row=>(!harness.value||row.harness===harness.value)&&(!model.value||(row.model||'__default__')===model.value)).map(row=>row.at)));
    totals.replaceChildren(periodGroup,streakGroup);
    const usageReport=report;
    renderUsageChart($('#metrics-chart'),usageReport,{metric:metric.value,style:style.value});
    const costFilters={...span.filters,harness:$('#metrics-cost-harness').value,model:$('#metrics-cost-model').value};
    const costReport=summarizeMetrics(rows,costFilters,span.until ?? Date.now()/1000,knownPrices());
    renderCostDonut($('#metrics-cost-split'),costReport,{note:unpricedNote(costReport)});
    renderOutcomesChart($('#metrics-outcomes'),report,{style:$('#metrics-outcomes-style').value});
    renderSubagents($('#metrics-subagents'),rows,filters,{what:'this period'});
    const insights=$('#metrics-insights');insights.replaceChildren();
    for(const [label,group] of [['Most-used model',report.models[0]],['Most-used harness',report.harnesses[0]]]) {
      const card=element('div','insight-card');
      card.append(element('span','metric-label',label),element('strong','',group?.tokens ? (getHarness(group.name)?.label || group.name) : 'Not reported'),element('p','',group?.tokens?`${(group.tokens/Math.max(1,report.tokens)*100).toFixed(1)}% of recorded tokens in this selection`:'Measured by input + output tokens'));
      insights.append(card);
    }
    const change=report.comparison, card=element('div','insight-card');
    card.append(element('span','metric-label','Compared with preceding period'),element('strong','',!change?'All-time view':`${change.absolute>=0?'+':''}${number(change.absolute)} tokens`),element('p','',!change?'Choose a shorter period to compare.':change.percent===null?'No recorded baseline; percentage unavailable.':`${change.percent>=0?'+':''}${change.percent.toFixed(1)}% · previous ${number(report.previous)} tokens`));insights.append(card);
    $('#metrics-chart-caption').textContent=`${usageReport.step===3600?'Hourly':usageReport.step===86400?'Daily':`${usageReport.step/86400}-day`} totals in your local timezone · Partial first/last buckets. Input without cache reads includes cache writes when not separately recorded.${usageReport.baselineOnly?' Resumed sessions without a prior reading establish a baseline first.':''}`;
    const key=JSON.stringify([filters,span.choice]);
    if(key!==pageKey){pageKey=key;dailyPage=0;breakdownPage=0;}
    const daily=$('#metrics-daily');daily.replaceChildren();
    const days=pageOf(report.daily,dailyPage,DAILY_PAGE);dailyPage=days.page;
    for(const day of days.items) {
      const row=element('tr');
      for(const value of [new Date(day.at*1000).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'}),number(day.input),number(day.output),number(day.cached),number(day.total),number(day.tools),day.costReports?formatCost(day.cost):'—'])row.append(element('td','',value));
      daily.append(row);
    }
    $('#metrics-daily-empty').hidden=report.daily.length>0;
    placePager(daily.closest('.metrics-table-wrap'),'metrics-daily-pager',pager({label:'Daily totals pages',...days,noun:'days',go:target=>{dailyPage=target;render();}}));
    const tools=$('#metrics-tools');tools.replaceChildren();
    if(!report.tools.length) tools.append(element('p','metrics-empty','No tool events in this selection.'));
    for(const tool of report.tools.slice(0,12)) {
      const row=element('div','metrics-tool');const label=element('div','metrics-tool-label');label.append(element('span','',tool.name),element('strong','',number(tool.count)));
      const bar=element('meter','metrics-tool-meter');bar.min=0;bar.max=Math.max(1,report.toolCount);bar.value=tool.count;bar.setAttribute('aria-label',`${tool.name}: ${tool.count} events`);row.append(label,bar);tools.append(row);
    }
    const body=$('#metrics-breakdown');body.replaceChildren();
    const groups=pageOf(report.groups,breakdownPage,BREAKDOWN_PAGE);breakdownPage=groups.page;
    for(const group of groups.items) {
      const row=element('tr');for(const value of [getHarness(group.harness)?.label||group.harness,group.model||'Harness default / not reported',group.reported?number(group.tokens):'Not reported',number(group.tools),number(group.runs),groupCost(group)])row.append(element('td','',value));body.append(row);
    }
    $('#metrics-breakdown-empty').hidden=report.groups.length>0;
    placePager(body.closest('.metrics-table-wrap'),'metrics-breakdown-pager',pager({label:'Harness and model pages',...groups,noun:'rows',go:target=>{breakdownPage=target;render();}}));
  }
  // `quiet` (the 30-second background refresh) keeps the button and status line still.
  async function refresh({quiet=false}={}) {
    if(loading)return;
    if(!native){$('#metrics-status').textContent='Desktop required · Metrics use local agent history and Noai activity.';render();return;}
    loading=true;
    if(!quiet){$('#metrics-refresh').disabled=true;$('#metrics-status').textContent='Loading local history…';}
    try {
      const [data,jobData]=await Promise.all([fetchMetrics(),fetchJobRuns ? fetchJobRuns().then(runs=>({runs})).catch(error=>({error:String(error)})) : Promise.resolve({runs:[]})]);
      jobRuns=jobData.runs || [];jobError=jobData.error ? `Job statistics unavailable: ${jobData.error}` : '';
      const nextRows=normalizeMetrics(data.records||[]);
      const pricesChanged=await loadPrices(nextRows);
      const changed=!quiet || nextRows.length!==rows.length || nextRows.at(-1)?.id!==rows.at(-1)?.id;
      rows=nextRows;hasData=rows.length>0 || !data.importStatus?.scanning;
      if(changed){options();render();}else if(pricesChanged)render();
      const importStatus=data.importStatus;
      updated=importStatus?.scanning?'Scanning local agent history':`Updated ${new Date().toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}`;
      sourceNote=[importStatus?.errors?`${number(importStatus.errors)} history files could not be read`:'',importStatus?.parseErrors?`${number(importStatus.parseErrors)} metric records could not be parsed`:''].filter(Boolean).join(' · ');
      status();
    }
    catch(error){if(!quiet)$('#metrics-status').textContent=`Cannot refresh metrics; any visible values are from the last successful load: ${String(error)}`;}
    finally {loading=false;if(!quiet)$('#metrics-refresh').disabled=false;}
  }
  harness.addEventListener('change',()=>{model.value='';options();render();});
  const saveCost=()=>{try{localStorage.setItem('noai.metrics-cost',JSON.stringify({harness:$('#metrics-cost-harness').value,model:$('#metrics-cost-model').value}));}catch{/* storage unavailable */}};
  $('#metrics-cost-harness').addEventListener('change',()=>{$('#metrics-cost-model').value='';savedCost.model='';savedCost.harness=$('#metrics-cost-harness').value;saveCost();options();render();});
  $('#metrics-cost-model').addEventListener('change',()=>{savedCost.model=$('#metrics-cost-model').value;saveCost();render();});
  for(const node of [model,metric,style,$('#metrics-outcomes-style')])node.addEventListener('change',render);
  for(const input of periodInputs)input.addEventListener('change',()=>{try{localStorage.setItem('noai.metrics-range',range.value);}catch{/* storage unavailable */}render();if(range.value==='custom')fromInput.focus();});
  for(const input of [fromInput,toInput])input.addEventListener('change',()=>{try{localStorage.setItem('noai.metrics-custom',JSON.stringify({from:fromInput.value,to:toInput.value}));}catch{/* storage unavailable */}render();});
  for(const id of saved)$(`#${id}`).addEventListener('change',event=>{try{localStorage.setItem(`noai.${id}`,event.target.value);}catch{/* storage unavailable */}});
  // The harness and model filters sit at the right of the time frame; once they
  // wrap onto a line of their own, they start at the left.
  const filterRow=document.querySelector('.dashboard-filters'),rangeRow=document.querySelector('.dashboard-range');
  if(filterRow&&rangeRow&&typeof ResizeObserver==='function'){
    const place=()=>filterRow.classList.toggle('is-wrapped',filterRow.offsetTop>rangeRow.offsetTop+rangeRow.offsetHeight/2);
    new ResizeObserver(place).observe(filterRow.parentElement);place();
  }
  $('#metrics-refresh').addEventListener('click',()=>void refresh());render();
  return {refresh,status,filters:()=>{const span=frame();return {harness:harness.value,model:model.value,since:span.since,until:span.until};}};
}
