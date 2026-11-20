// Two-factor sign-in, held by Incus Control. The Dashboard passes the code through at
// sign-in, proxies the account routes, and draws the setup QR code: the pattern is computed
// here and returned as rows of 0/1, so the browser draws it as SVG and no library markup is
// inserted into the page.
import qrcode from 'qrcode-generator';
const bad=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode,expose:true});

// The second factor from a sign-in body: a 6-digit code or a recovery code, or nothing.
export function secondFactor(body){
  const code=typeof body?.code==='string'?body.code.replace(/\s/g,''):'',recovery=typeof body?.recoveryCode==='string'?body.recoveryCode.trim():'';
  if(code&&!/^\d{6}$/.test(code))throw bad('Enter the 6-digit code from your authenticator app');
  if(recovery&&!/^[A-Za-z2-7]{5}-?[A-Za-z2-7]{5}$/.test(recovery))throw bad('A recovery code looks like ABCDE-FGHIJ');
  return code?{code}:recovery?{recoveryCode:recovery}:{};
}

export function qrRows(text){
  if(typeof text!=='string'||!text.startsWith('otpauth://totp/')||text.length>512)throw bad('Invalid setup link',502);
  const q=qrcode(0,'M');q.addData(text);q.make();
  const n=q.getModuleCount(),rows=[];
  for(let r=0;r<n;r++){let row='';for(let c=0;c<n;c++)row+=q.isDark(r,c)?'1':'0';rows.push(row);}
  return rows;
}

// What a Control two-factor response may carry to the browser.
export function statusView(s){return {available:s?.available===true,enabled:s?.enabled===true,enabledAt:typeof s?.enabledAt==='string'?s.enabledAt.slice(0,40):null,recoveryCodesLeft:Number.isInteger(s?.recoveryCodesLeft)?s.recoveryCodesLeft:null};}
export const codesView=codes=>Array.isArray(codes)?codes.filter(c=>typeof c==='string'&&/^[A-Z2-7]{5}-[A-Z2-7]{5}$/.test(c)).slice(0,20):[];
