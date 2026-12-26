// Whether a list of owned paths (platform/modules/*.module.json) covers a file: by name, or with the folder it lies in.
export const covers=(owns,file)=>owns.some(owned=>file===owned||file.startsWith(owned+'/'));
