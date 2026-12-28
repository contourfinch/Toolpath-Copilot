export function assessTaskCoverage(expectedIds,coverage,operationIds,blockers=[]){
  if(expectedIds===undefined)return {evaluated:false,complete:null,errors:[],basis:'Task coverage was not supplied; configuration validity does not establish task completion.'};
  const errors=[],entries=Array.isArray(coverage)?coverage.filter(f=>f&&typeof f==='object'):[];
  const fail=(code,message,feature_id)=>errors.push({code,message,...(feature_id?{feature_id}:{})});
  for(const id of new Set(expectedIds)){
    const matches=entries.filter(f=>f.feature_id===id);
    if(matches.length!==1){fail('FEATURE_COVERAGE_MISSING','Required feature needs exactly one coverage record',id);continue;}
    const feature=matches[0];
    if(feature.status!=='covered'){fail('FEATURE_UNRESOLVED',feature.reason||'Required feature is unresolved or deferred',id);continue;}
    if(!Array.isArray(feature.operation_ids)||!feature.operation_ids.length){fail('FEATURE_HAS_NO_OPERATIONS','Covered feature has no assigned operations',id);continue;}
    if(feature.operation_ids.some(op=>!operationIds.includes(op)))fail('FEATURE_OPERATION_MISSING','Feature refers to an operation outside the actual project',id);
  }
  if(!Array.isArray(blockers))fail('TASK_BLOCKED','Invalid blockers declaration');
  else for(const blocker of blockers)fail('TASK_BLOCKED',blocker);
  return {evaluated:true,complete:errors.length===0,expected_feature_ids:[...new Set(expectedIds)],errors,
    basis:'Declared feature-to-operation coverage checked against actual operation IDs; simulated stock correctness remains unreviewed.'};
}
