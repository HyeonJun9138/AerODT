// The answers of a calculation that reports on its way: one JSON record a line, the last one holds the result.
export async function readProgress(response,onProgress){
  // A transport chunk can end in the middle of a Korean character or an event.
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let tail='';
  try{
    for(;;){
      const {done,value}=await reader.read();
      tail+=decoder.decode(value,{stream:!done});
      const rows=tail.split('\n');
      tail=done?'':rows.pop();
      for(const row of rows){
        if(!row.trim())continue;
        const record=JSON.parse(row);
        if(record.error)throw Error(record.error.detail);
        if(record.result)return record.result;
        onProgress(record);
      }
      if(done)throw Error('Flight Lab: incomplete response');
    }
  }finally{reader.releaseLock();}
}
