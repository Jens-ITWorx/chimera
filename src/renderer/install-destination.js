(function installDestinationSelector() {
 'use strict';
 let options=[],requiredBytes=0,generation=0,busy=false,lastInput=null,errorMessage='',rawEdited=false;
 const tr=(key,fallback)=>window.t?.('install.destination.'+key,fallback)||fallback;
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const bytes=value=>value==null?tr('unknown','unknown'):value>=1024**3?(value/1024**3).toFixed(1)+' GB':value>=1024**2?(value/1024**2).toFixed(1)+' MB':Math.max(0,value)+' B';
 const reason=code=>tr('reason.'+code,code);
 const element=id=>document.getElementById(id);
 function selected(){return options.find(item=>String(item.volumeId)===element('install-destination-volume')?.value)||null;}
 function expertOpen(){return element('install-expert-destination')?.open===true;}
 function guidance(option){
  const codes=option?.reasons||[];
  if(codes.includes('insufficient-capacity'))return tr('help.space','Choose a volume with more free space, or free space there and refresh.');
  if(codes.includes('offline-volume'))return tr('help.offline','Reconnect this storage volume, then refresh.');
  if(codes.includes('capacity-unknown'))return tr('help.unknownSpace','Free space is unknown. Refresh storage or choose a checked volume.');
  if(codes.some(code=>/capability|compatibility|incompatible/.test(code)))return tr('help.capability','Refresh to check this volume. If it stays unavailable, choose a supported destination.');
  return tr('help.refresh','Refresh storage to check whether this destination is ready.');
 }
 function renderStatus(){
  const status=element('install-destination-status'),option=selected(),select=element('install-destination-volume'),customMissing=expertOpen()&&rawEdited&&!element('install-ftp-path')?.value?.trim();
  if(select){select.disabled=busy;select.setAttribute('aria-describedby','install-destination-status');}const rawInput=element('install-ftp-path');if(rawInput)rawInput.disabled=busy;
  if(!status)return;
  status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.setAttribute('aria-busy',String(busy));
  status.className='install-destination-status '+(!busy&&!errorMessage&&!customMissing&&option?.eligible?'is-eligible':'is-ineligible');
  if(busy)status.textContent=tr('refreshing','Refreshing storage evidence…');
  else if(errorMessage)status.textContent=errorMessage+' '+tr('help.retry','Try refreshing again. Your destination will not be changed automatically.');
  else if(option){
   status.innerHTML='<strong>'+esc(option.eligible?tr('eligible','Eligible destination'):tr('unavailable','Destination unavailable'))+'</strong><span>'+esc(tr('required','Required'))+' '+esc(bytes(requiredBytes))+' · '+esc(tr('free','Free'))+' '+esc(bytes(option.freeBytes))+' · '+esc(tr('projected','Projected'))+' '+esc(bytes(option.projectedFreeBytes))+'</span>';
   if(expertOpen()&&rawEdited){const notice=document.createElement('span');notice.textContent=customMissing?tr('help.expertEmpty','Enter a custom destination, or close Expert to use the selected volume.'):tr('help.expert','Your custom Expert path will be used. The space shown here belongs to the selected volume.');status.append(notice);}if(!option.eligible){const help=document.createElement('span');help.textContent=(option.reasons||[]).map(reason).join(', ')+'. '+guidance(option);status.append(help);}
   if(option.capacityEvidence){const detail=document.createElement('span'),evidence=option.capacityEvidence;detail.textContent=tr('observed','Observed')+' '+(Number.isFinite(evidence.observedAt)&&evidence.observedAt>0?(window.chimeraDateTime?.(evidence.observedAt)||tr('unknown','unknown')):tr('unknown','unknown'));status.append(detail);}
   if(option.compatibility)status.insertAdjacentHTML('beforeend',window.chimeraCompatibilityGuidance?.markup?.(option.compatibility)||'');
  }else status.textContent=options.length?tr('help.choose','Select a storage volume to see its space and next step.'):tr('help.empty','No storage volumes are known for this console. Connect the console and scan its storage, then refresh.');
  const button=element('install-destination-refresh');if(button){button.disabled=busy||!lastInput;button.textContent=busy?tr('refreshing','Refreshing storage evidence…'):tr('refresh','Refresh storage evidence');}
  if(typeof updateInstallConfirmState==='function')updateInstallConfirmState('pfs');
 }
 function syncRaw(){const option=selected(),raw=element('install-ftp-path');if(raw&&!rawEdited&&option?.suggestedRemotePath)raw.value=option.suggestedRemotePath;}
 function ensureRefresh(){const select=element('install-destination-volume');if(!select||element('install-destination-refresh'))return;const button=document.createElement('button');button.id='install-destination-refresh';button.type='button';button.className='btn btn-sm';button.addEventListener('click',()=>{void refresh().catch(()=>{});});select.after(button);}
 async function load({titleId,required=0,legacyPath='',refresh:renew=false}={}){
  const ticket=++generation,previous=renew?element('install-destination-volume')?.value||'':'';
  requiredBytes=Math.max(0,Number(required)||0);lastInput={titleId,required,legacyPath};busy=true;errorMessage='';
  if(!renew)rawEdited=false;
  ensureRefresh();renderStatus();
  try{
   const method=renew?window.pork.refreshInstallDestinations:window.pork.installDestinations;
   if(typeof method!=='function')throw new Error(tr('refreshUnavailable','Storage refresh is unavailable.'));
   const packet=await method({titleId,requiredBytes});if(ticket!==generation)return null;
   if(renew&&packet?.refresh?.available===false)throw new Error(tr('refreshFailed','Storage could not be observed. Select again after a successful refresh.'));
   options=Array.isArray(packet?.destinations)?packet.destinations:[];
   const select=element('install-destination-volume'),raw=element('install-ftp-path');if(raw&&!renew)raw.value=legacyPath||'';
   if(select){select.innerHTML='<option value="">'+esc(tr('choose','Select a destination volume'))+'</option>'+options.map((option,index)=>'<option value="'+esc(option.volumeId)+'">'+esc(option.deviceName)+' · '+esc(tr('volume','Volume')+' '+(index+1))+' · '+esc(option.eligible?bytes(option.freeBytes)+' '+tr('free','free'):(option.reasons||[]).map(reason).join(', '))+'</option>').join('');select.value=renew?(options.some(option=>String(option.volumeId)===previous)?previous:''):(options.find(option=>option.eligible)?.volumeId||options[0]?.volumeId||'');}
   syncRaw();return packet;
  }catch(error){if(ticket!==generation)return null;options=[];errorMessage=typeof plainTransportError==='function'?plainTransportError(error.message):String(error.message);const select=element('install-destination-volume');if(select){select.innerHTML='';select.value='';}throw error;
  }finally{if(ticket===generation){busy=false;renderStatus();}}
 }
 function refresh(){if(!lastInput||busy)return Promise.resolve(null);return load({...lastInput,refresh:true});}
 function selection(){if(busy||errorMessage)return null;const option=selected();const custom=element('install-ftp-path')?.value?.trim()||'';if(expertOpen()&&rawEdited)return custom?{destinationVolumeId:null,remotePath:custom,expertRawPath:true}:null;if(option?.eligible)return {destinationVolumeId:option.volumeId,remotePath:option.suggestedRemotePath,expertRawPath:false};const raw=element('install-ftp-path')?.value?.trim()||'';return expertOpen()&&raw?{destinationVolumeId:null,remotePath:raw,expertRawPath:true}:null;}
 element('install-destination-volume')?.addEventListener('change',()=>{syncRaw();renderStatus();});
 element('install-expert-destination')?.addEventListener('toggle',renderStatus);
 element('install-ftp-path')?.addEventListener('input',()=>{rawEdited=true;renderStatus();});
 window.chimeraInstallDestination=Object.freeze({load,refresh,selection,isReady:()=>Boolean(selection())});
})();
