import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,realpathSync} from 'node:fs';
import {dirname,join,isAbsolute,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {pythonEnvironment} from './python-environment.mjs';

const script=fileURLToPath(import.meta.url),root=dirname(dirname(script));
const venv=join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');

export async function checkCamEnvironment(source,{install=false}={}){
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(major<24||(major===24&&minor<20))throw Error('Use Node 24.20 or newer for Makera CAM.');
  const exe=source.MAKERA_STUDIO_EXE;
  if(!exe||!isAbsolute(exe)||!existsSync(exe))throw Error('Set MAKERA_STUDIO_EXE to the supported Studio executable.');
  checkNodeDependencies(source,install);
  await checkStudio(exe);
  return checkPython(source,install);
}

function checkNodeDependencies(source,install){
  const missing=nodeDependencies();
  if(missing.length){
    if(!install)throw Error('Missing or mismatched Node packages: '+missing.join(', ')+'. Run the preflight with --install.');
    const npm=source.npm_execpath||join(dirname(process.execPath),process.platform==='win32'?'node_modules/npm/bin/npm-cli.js':'../lib/node_modules/npm/bin/npm-cli.js');
    if(!existsSync(npm))throw Error('Run npm install from this checkout, then repeat the CAM check.');
    run(process.execPath,[npm,'ci','--no-audit','--no-fund'],source);
    if(nodeDependencies().length)throw Error('Node packages still differ from package.json after installation.');
  }
}

async function checkStudio(exe){
  // Load the real server modules without opening a native connection.
  await import('../native/mcp-server.mjs');
  const {STUDIO_STOCK_SHA,DEXEL_STOCK_SHA}=await import('../native/simulation-stock.mjs');
  if(createHash('sha256').update(readFileSync(exe)).digest('hex')!==STUDIO_STOCK_SHA)
    throw Error('Unsupported Makera Studio build. The pinned executable is required.');
  const dll=join(dirname(exe),'dexeltool.dll');
  if(!existsSync(dll)||createHash('sha256').update(readFileSync(dll)).digest('hex')!==DEXEL_STOCK_SHA)
    throw Error('Missing or unsupported dexeltool.dll next to the Studio executable.');
}

function checkPython(source,install){
  const local=dirname(dirname(venv));
  const projectPython=!source.MAKERA_PYTHON||
    (isAbsolute(source.MAKERA_PYTHON)&&!relative(venv,source.MAKERA_PYTHON));
  if(projectPython&&!existsSync(venv)){
    if(existsSync(local)&&relative(realpathSync(root),realpathSync(local))!=='.venv')
      throw Error('Cannot create a project environment in a redirected .venv.');
    if(!install)throw Error('No project Python environment. Run the preflight with --install.');
    run(process.platform==='win32'?'python':'python3',['-m','venv','.venv'],source);
  }
  const env=pythonEnvironment(source,venv);
  const python=env.MAKERA_PYTHON;
  if(!python)throw Error('Project Python could not be found.');
  const probe=['scripts/check-cam-python.py'];
  let result=run(python,probe,env,true);
  if(result.status===2&&install&&projectPython&&isLocalEnvironment(local,env)){
    console.log('Installing project Python dependencies in .venv');
    run(python,['-m','pip','--isolated','install','--disable-pip-version-check','-r','requirements-models.txt','.'],env);
    result=run(python,probe,env,true);
  }
  if(result.status!==0)throw Error('CAM Python check failed for '+python+'. '+(result.stderr||result.stdout).trim()+
    ' Use the project .venv with --install or repair the configured MAKERA_PYTHON environment.');
  console.log('CAM checks passed. Studio build, MCP modules and '+result.stdout.trim()+' ('+python+')');
  return env;
}

function isLocalEnvironment(local,env){
  if(!existsSync(join(local,'pyvenv.cfg'))||relative(realpathSync(root),realpathSync(local))!=='.venv')return false;
  const check='import sys, os; sys.exit(sys.prefix == sys.base_prefix or not os.path.samefile(sys.prefix,sys.argv[1]))';
  return run(env.MAKERA_PYTHON,['-c',check,local],env,true).status===0;
}

function nodeDependencies(){
  const {dependencies}=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
  return Object.entries(dependencies).filter(([name,version])=>{
    const file=join(root,'node_modules',name,'package.json');
    return !existsSync(file)||JSON.parse(readFileSync(file,'utf8')).version!==version;
  }).map(([name])=>name);
}

function run(command,args,env,probe=false){
  const result=spawnSync(command,args,{cwd:root,env,windowsHide:true,encoding:'utf8',stdio:probe?'pipe':'inherit'});
  if(result.error)throw result.error;
  if(!probe&&result.status!==0)throw Error('Dependency setup failed for '+command);
  return result;
}

if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(script)){
  await checkCamEnvironment(process.env,{install:process.argv.includes('--install')});
}
