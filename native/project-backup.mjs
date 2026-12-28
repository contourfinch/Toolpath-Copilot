import {access, mkdir, readFile, stat} from 'node:fs/promises';
import {dirname, extname, isAbsolute} from 'node:path';

export async function backupAndResetProject(active, backupPath) {
  await validateBackupPath(backupPath);
  const api=active.script.exports,initial=await api.status();
  if(initial.coordinate==='0x0'&&!initial.paths.length){
    const models=await api.models(),layers=await api.layers();
    if(!models.models.length&&!layers.layers.length){
      active.reportStage?.('backup_not_needed_empty_startup');
      return {backup_skipped:'empty_startup'};
    }
  }
  const before=await saveProjectBackup(active,backupPath);
  try {
    await active.script.exports.resetproject({backup_path:backupPath,expected_coordinate:before.coordinate});
  } catch (error) {
    throw new Error(`Native reset failed; backup retained at ${backupPath}: ${error.message}`);
  }
  return {backup_path:backupPath};
}

export async function saveProjectBackup(active, backupPath) {
  await validateBackupPath(backupPath);
  const api = active.script.exports;
  active.reportStage?.('backup_read_state');
  const before = await api.status();
  await mkdir(dirname(backupPath), {recursive:true});
  active.reportStage?.('backup_save');
  const saved = await api.saveproject({path:backupPath});
  active.reportStage?.('backup_verify');
  if (!saved.ok || saved.path_count !== before.paths.length) throw new Error('Backup save failed; project was not reset');
  const info = await stat(backupPath);
  if (!info.isFile() || info.size < 22) throw new Error('Backup file is missing or empty; project was not reset');
  const bytes = await readFile(backupPath);
  if (bytes.readUInt32LE(0) !== 0x04034b50) throw new Error('Backup is not a Studio ZIP archive; project was not reset');
  active.reportStage?.('backup_complete');
  return before;
}

async function validateBackupPath(backupPath) {
  if (!isAbsolute(backupPath) || extname(backupPath).toLowerCase() !== '.mks') {
    throw new Error('backup_path must be an absolute new .mks path');
  }
  try { await access(backupPath); throw new Error('Refusing to overwrite an existing backup'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
