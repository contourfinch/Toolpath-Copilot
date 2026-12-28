import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

export function requestTimeoutMs(method) {
  // Native calculation and preview preparation can legitimately outlast a minute.
  return method === 'tools/call' ? 15 * 60 * 1000 : 60000;
}

export async function withStudioClient(run) {
  const server = fileURLToPath(new URL('./mcp-server.mjs', import.meta.url));
  const child = spawn(process.execPath, [server], {stdio: ['pipe', 'pipe', 'pipe']});
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const client = createClient(child);
  try {
    await client.request('initialize', {protocolVersion: '2025-03-26', capabilities: {},
      clientInfo: {name: 'makera-workflow', version: '0.2.0'}});
    client.notify('notifications/initialized');
    return await run(client);
  } finally {
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
      const timeout = setTimeout(() => child.kill(), 40000);
      await new Promise(resolve => child.once('exit', resolve));
      clearTimeout(timeout);
    }
    if (stderr) process.stderr.write(stderr);
  }
}

function createClient(child) {
  let number = 0;
  let buffer = '';
  const pending = new Map();
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      const item = pending.get(message.id);
      if (!item) continue;
      pending.delete(message.id);
      clearTimeout(item.timeout);
      if (message.error) item.reject(new Error(JSON.stringify(message.error)));
      else item.resolve(message.result);
    }
  });
  child.once('exit', code => {
    for (const item of pending.values()) { clearTimeout(item.timeout); item.reject(new Error(`MCP exited (${code})`)); }
    pending.clear();
  });
  const notify = (method, params) => child.stdin.write(JSON.stringify({jsonrpc: '2.0', method, params}) + '\n');
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++number;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out; do not retry mutations automatically`)); }, requestTimeoutMs(method));
    pending.set(id, {resolve, reject, timeout});
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
  });
  const tool = async (name, args = {}) => {
    const result = await request('tools/call', {name, arguments: args});
    if (result.isError) throw new Error(result.content.map(item => item.text ?? '').join('\n'));
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  return {request, notify, tool};
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  const result = await withStudioClient(client => client.tool(process.argv[2], JSON.parse(process.argv[3] ?? '{}')));
  console.log(JSON.stringify(result, null, 2));
}
