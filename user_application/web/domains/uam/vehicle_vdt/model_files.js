// Only numeric data enters a configuration. XML equations, system paths and executable content stay in the installed package.
export function readAeroXml(text, name, Parser, axes) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('수치표만 포함한 기체 XML을 선택하세요.');
  const xml = new Parser().parseFromString(text, 'application/xml');
  if (xml.querySelector('parsererror')) throw new Error('XML 형식을 확인하세요.');
  const coefficients = Object.create(null);
  for (const fn of xml.querySelectorAll('aerodynamics > function')) {
    const key = fn.getAttribute('name')?.split('/').at(-1);
    if (!key || Object.hasOwn(coefficients,key)) throw new Error('공력계수 이름이 비어 있거나 중복됩니다.');
    const data = fn.querySelector(':scope > table > tableData');
    if (data) {
      const variables = [...fn.querySelectorAll(':scope > table > independentVar')];
      if (!Object.hasOwn(axes,key) || variables.length!==Object.keys(axes[key]).length ||
          variables.some(v=>axes[key][v.getAttribute('lookup')??'row']!==v.textContent.trim())) {
        throw new Error(key+' 공력표의 입력 축과 각도 단위가 KP-2 정의와 다릅니다.');
      }
      const rows = data.textContent.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean)
        .map(line => line.split(/\s+/).map(Number));
      const columns = axes[key].column ? rows.shift() : [];
      coefficients[key] = {rows:rows.map(r=>r[0]), columns, values:rows.map(r=>r.slice(1))};
    } else {
      const scalar = fn.querySelector(':scope > value')?.textContent.trim();
      if (!scalar) throw new Error(key+' 수치표 또는 상숫값이 필요합니다.');
      coefficients[key] = {rows:[], columns:[], values:[[Number(scalar)]]};
    }
  }
  return {format:'aerodt.aerodb.v1', name, coefficients};
}

const tablesFor = {airframe:[], motor:[], propeller:['C_THRUST','C_POWER'], battery:['V_oc']};
const fieldKeys = (model,group) => Object.keys(model.fields).filter(key=>model.fields[key].group===group);
const sameKeys = (object,keys) => object && !Array.isArray(object) && typeof object==='object' &&
  Object.keys(object).length===keys.length && keys.every(key=>Object.hasOwn(object,key));

export function exportComponent(setup, model, group) {
  const values = Object.fromEntries(fieldKeys(model,group).map(key=>[key,setup.values[key]??model.fields[key].value]));
  const tables = Object.fromEntries(tablesFor[group].map(key=>{
    const source=model.equipment[key], edits=setup.edits[key]??{};
    return [key,{...source,values:source.values.map((row,r)=>row.map((v,c)=>edits[r+','+c]??v))}];
  }));
  return {format:'aerodt.component.v1', model:model.model, group, values, tables};
}

export function replaceComponent(setup, model, group, file) {
  const fields=fieldKeys(model,group), keys=tablesFor[group];
  if (file?.format!=='aerodt.component.v1'||file.model!==model.model||file.group!==group||
      !sameKeys(file.values,fields)||!sameKeys(file.tables,keys)) {
    throw new Error('선택한 기체와 항목에 맞는 구성품 DB 파일이 필요합니다.');
  }
  const next={...setup,values:{...setup.values},edits:{...setup.edits}};
  for (const key of fields) {
    if (file.values[key]===model.fields[key].value) delete next.values[key];
    else next.values[key]=file.values[key];
  }
  for (const key of keys) {
    const grid=file.tables[key], baseline=model.equipment[key];
    if (!grid || ['rows','columns'].some(axis=>JSON.stringify(grid[axis])!==JSON.stringify(baseline[axis])) ||
        !Array.isArray(grid.values) || grid.values.length!==baseline.values.length) throw new Error(key+' 기준 축을 확인하세요.');
    const edits={};
    grid.values.forEach((row,r)=>{
      if (!Array.isArray(row)||row.length!==baseline.values[r].length) throw new Error(key+' 열 개수를 확인하세요.');
      row.forEach((v,c)=>{if(v!==baseline.values[r][c])edits[r+','+c]=v;});
    });
    if (Object.keys(edits).length) next.edits[key]=edits;else delete next.edits[key];
  }
  return next;
}
