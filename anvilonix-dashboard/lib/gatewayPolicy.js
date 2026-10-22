// Baseline: NginxProxyManager v2.16.0 block-exploits.conf (MIT).
// Fixed query/agent signatures, case-sensitive and raw-query based like NPM.
// No body inspection, decoding, custom expressions or claims of complete WAF coverage.
const queryPatterns=["union.*select.*\\(", "union.*all.*select.*", "concat.*\\(", "[a-zA-Z0-9_]=http://", "[a-zA-Z0-9_]=(\\.\\.//?)+", "[a-zA-Z0-9_]=/([a-z0-9_.]//?)+", "(<|%3C).*script.*(>|%3E)", "GLOBALS(=|\\[|%[0-9A-Z]{0,2})", "_REQUEST(=|\\[|%[0-9A-Z]{0,2})", "proc/self/environ", "mosConfig_[a-zA-Z_]{1,21}(=|%3D)", "base64_(en|de)code\\(.*\\)", "\\b(ultram|unicauca|valium|viagra|vicodin|xanax|ypxaieo)\\b", "\\b(erections|hoodia|huronriveracres|impotence|levitra|libido)\\b", "\\b(ambien|blue\\spill|cialis|cocaine|ejaculation|erectile)\\b", "\\b(lipitor|phentermin|pro[sz]ac|sandyauer|tramadol|troyhamby)\\b"];
const agentPatterns=["Indy Library", "libwww-perl", "GetRight", "GetWeb!", "Go!Zilla", "Download Demon", "Go-Ahead-Got-It", "TurnitinBot", "GrabNet"];
export function gatewaySecurityRules(route){
  if(route.securityPolicy!=='npm-basic-v1')return '';
  return ' @blocked_query vars_regexp {http.request.uri.query} `'+queryPatterns.map(p=>'('+p+')').join('|')+'`\n'
    +' @blocked_agent header_regexp User-Agent `'+agentPatterns.map(p=>'('+p+')').join('|')+'`\n'
    +' respond @blocked_query "Request blocked by Gateway policy" 403\n'
    +' respond @blocked_agent "Request blocked by Gateway policy" 403\n';
}
