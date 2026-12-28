import {existsSync} from 'node:fs';
import {delimiter,dirname,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';

// Share the MCP interpreter with local measurement commands in the agent process.
export function pythonEnvironment(source, fallback=fileURLToPath(new URL(
    process.platform==='win32'?'../.venv/Scripts/python.exe':'../.venv/bin/python',import.meta.url))){
  const python=source.MAKERA_PYTHON||(existsSync(fallback)?fallback:null);
  if(!python)return {...source};
  if(!isAbsolute(python)||!existsSync(python))throw Error('Set MAKERA_PYTHON to an existing absolute Python executable.');
  const key=Object.keys(source).find(k=>k.toUpperCase()==='PATH')??'PATH';
  const parts=(source[key]??'').split(delimiter).filter(entry=>entry&&entry!==dirname(python));
  return {...source,MAKERA_PYTHON:python,[key]:[dirname(python),...parts].join(delimiter)};
}
