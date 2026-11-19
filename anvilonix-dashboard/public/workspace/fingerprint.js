// Long certificate and image fingerprints: show the start, keep the full value on hover
// and one click away (the copy button is handled by workspace.js's [data-copy] listener).
import {icon} from './icons.js';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// "AA:BB:…" or "aabb…" (64 hex) -> "aa:bb:cc:dd:ee:ff:00:11…"; anything else is cut at 24.
export function shortFingerprint(value){
 const raw=String(value??''),hex=raw.replace(/:/g,'').toLowerCase();
 if(/^[0-9a-f]{16,}$/.test(hex))return hex.slice(0,16).match(/../g).join(':')+'…';
 return raw.length>24?raw.slice(0,24)+'…':raw;
}
export function fingerprintChip(value,label='fingerprint'){
 if(!value)return '<span class="muted">Not reported</span>';
 return `<span class="fingerprint"><code title="${esc(value)}">${esc(shortFingerprint(value))}</code><button type="button" class="copy-button" data-copy="${esc(value)}" aria-label="Copy ${esc(label)}" title="Copy">${icon('copy')}</button></span>`;
}
