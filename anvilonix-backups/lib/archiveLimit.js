// An explicit compressed transfer ceiling, distinct from a disk capacity bound.
export function archiveLimitGiB(value,mode){
 if(value===undefined||value===null||value==='')return null;
 if(mode!=='s3'||!Number.isInteger(value)||value<1||value>312)throw Object.assign(Error('An S3 transfer limit must be a whole number from 1 to 312 GiB'),{statusCode:400,expose:true});
 return value;
}
