export function cutterIdentity(tool){
  // Profiles/feeds may differ for one cutter; changed geometry must remain distinct.
  return JSON.stringify([tool.id??tool.toolName,...['toolType','diameter','fluteLength','shoulderLength','stickoutLength','handleDiameter','angle','cornerRadius','tipDiameter'].map(k=>tool[k]??null)]);
}

export function planToolNumbers(paths){
  const assignments=new Map(),owners=new Map(),changes=[];
  const reserved=new Set(paths.flatMap(p=>p.tools??[]).map(t=>t.toolNumber).filter(validToolNumber));
  for(const path of paths)for(const [tool_index,tool] of (path.tools??[]).entries()){
    const key=cutterIdentity(tool);
    let number=assignments.get(key);
    if(number===undefined){
      number=tool.toolNumber;
      if(!validToolNumber(number)||owners.has(number)){
        number=1;while(reserved.has(number)||owners.has(number))number++;
        if(number>999)throw new Error('No free tool number in 1..999');
      }
      assignments.set(key,number);owners.set(number,key);reserved.add(number);
    }
    if(tool.toolNumber!==number)changes.push({operation_id:path.id,tool_index,from:tool.toolNumber??null,to:number});
  }
  return changes;
}

export function validToolNumber(number){return Number.isInteger(number)&&number>=1&&number<=999;}

export function assertPreviewToolNumbers(paths){
  const owners=new Map();
  for(const path of paths)for(const tool of path.tools??[]){
    const number=tool.toolNumber,key=cutterIdentity(tool);
    if(!validToolNumber(number))throw new Error('Preview requires valid tool numbers; run assign_tool_numbers after adding or replacing operations');
    if(owners.has(number)&&owners.get(number)!==key)throw new Error(`Preview cutter conflict at T${number}; run assign_tool_numbers after adding or replacing operations, then retry Preview`);
    owners.set(number,key);
  }
}
