export function classifyStudioDialog(dialog,context){
  const normalize=value=>String(value??'').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().toLowerCase();
  const title=normalize(dialog.title);
  const text=dialog.labels.map(normalize).filter(t=>t&&t!==title).join(' ');
  const buttons=dialog.buttons.filter(b=>normalize(b.text));
  const known=title==='error'&&text==='the shapes intersect and cannot generate contour path!';
  const calculation=context?.tool==='generate_toolpath'&&typeof context.operation_id==='string';
  const acknowledge=known&&calculation&&buttons.length===1&&normalize(buttons[0].text)==='ok';
  return {code:known?'INTERSECTING_CONTOUR_SHAPES':'UNRECOGNIZED_DIALOG',
    recovery:acknowledge?'acknowledge_error':'requires_user',
    button_index:acknowledge?buttons[0].index:null};
}
