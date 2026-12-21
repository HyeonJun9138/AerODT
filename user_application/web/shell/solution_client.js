// Reads the solution catalogue the server builds from its manifests.
export const SOLUTIONS_URL='/api/v1/solutions';

export async function loadSolutions(getJSON){
  const body=await getJSON(SOLUTIONS_URL);
  if(body?.schema_version!==1||!Array.isArray(body.solutions))throw new Error('알 수 없는 솔루션 목록 형식');
  return body;
}
export function moduleLabeller(catalog){
  const labels=new Map((catalog?.modules??[]).map(module=>[module.id,module.label]));
  return id=>labels.get(id)??id;
}
