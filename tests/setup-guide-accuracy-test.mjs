import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

async function main(){
  const root=fileURLToPath(new URL('../',import.meta.url));
  const python=process.env.MAKERA_PYTHON??fileURLToPath(new URL(process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url));
  execFileSync(python,['tests/setup-guide-accuracy-test.py'],{cwd:root,stdio:'inherit'});
  const controls=await readFile(new URL('../setup-guide/accuracy-panel.js',import.meta.url),'utf8');
  const panel=await readFile(new URL('../setup-guide/accuracy-panel.html',import.meta.url),'utf8');
  assert.match(panel,/sandbox="allow-scripts"/);
  checkNavigation(controls,'');
  checkNavigation(controls,'#accuracy');
  console.log('Setup guide accuracy: source and cumulative evidence binding, presentation-only revision, portable iframe, deep link and view switching passed (offline).');
}

function checkNavigation(controls,hash){
  const flags=new Set(),handlers={},elements={};
  const main={classList:{toggle:(name,on)=>on?flags.add(name):flags.delete(name)}};
  const ui=id=>elements[id]??={closest:()=>main,setAttribute(k,v){this[k]=v;},hasAttribute(k){return this[k]!==undefined;}};
  const html='<html><head></head><body>0.2 mm · Σ</body></html>';
  const context={ui,DATA:{stock_accuracy:{html_base64:Buffer.from(html).toString('base64')}},atob,TextDecoder,
    window:{location:{hash},addEventListener:(event,fn)=>{handlers[event]=fn;}}};
  vm.runInNewContext(controls,context);
  const frame=ui('stock-accuracy-frame');
  assert.equal(Boolean(frame.srcdoc),hash==='#accuracy');
  ui('accuracy-section').onclick();
  assert.equal(ui('stock-accuracy-panel').hidden,false);assert.equal(context.window.location.hash,'accuracy');
  assert.match(frame.srcdoc,/default-src 'none'/);assert.match(frame.srcdoc,/connect-src 'none'/);assert(frame.srcdoc.includes('0.2 mm · Σ'));
  const loaded=frame.srcdoc;
  ui('guide-section').onclick();assert(ui('stock-accuracy-panel').hidden);
  assert.equal(ui('guide-section')['aria-pressed'],'true');assert(!flags.has('accuracy-open'));
  context.window.location.hash='#accuracy';handlers.hashchange();assert(flags.has('accuracy-open'));assert.equal(frame.srcdoc,loaded);
}

await main();
