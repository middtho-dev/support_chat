'use strict';
window.TalkPanel=(()=>{
 let generation=0,current,refreshTimer,owner,drafts={},baseline=null;
 function pause(){generation++;clearTimeout(refreshTimer);current=null;$('talk-dialog')?.close();}
 function reset(){pause();owner=null;drafts={};baseline=null;$('talk')?.replaceChildren();}
 const settingsKeys=['max-voice','max-rooms','registrationsEnabled','maintenance','updatesEnabled'];
 const settingsFrom=c=>[String(c.maxVoice),String(c.maxRooms),!!c.registrationsEnabled,!!c.maintenance,!!c.updatesEnabled];
 function remember(key){
   const el=$('talk-'+key);
   drafts[key]=el.type==='checkbox'?el.checked:el.value;
   if(settingsKeys.includes(key)){
     baseline??=settingsFrom(current.config);
     checkConflict(current.config);
   }
 }
 function checkConflict(config){
   const values=settingsFrom(config);
   const labels=['Участники','Комнаты','Регистрация','Обслуживание','Обновления'];
   const changes=baseline?values.flatMap((v,i)=>baseline[i]===v?[]:[labels[i]+' — '+(typeof v==='boolean'?(v?'вкл.':'выкл.'):v)]):[];
   $('talk-settings-state').textContent=changes.length?'Изменено на сервере. '+changes.join(' · ')+'. Сверьте значения перед сохранением.':baseline?'Есть несохранённые изменения':'';
   $('talk-settings-keep').hidden=!changes.length;
   $('talk-settings-undo').disabled=!baseline;
   $('talk-settings').querySelector('[type=submit]').disabled=!!changes.length||!baseline;
 }
 function discardSettings(){
   baseline=null;const values=settingsFrom(current.config);
   settingsKeys.forEach((key,i)=>{delete drafts[key];const el=$('talk-'+key);el[el.type==='checkbox'?'checked':'value']=values[i];});
   checkConflict(current.config);
 }
 function ask(title,label,value,submit,expected){
   const dialog=$('talk-dialog'),input=$('talk-entry');
   $('talk-dialog-title').textContent=title;
   $('talk-dialog-label').textContent=label;
   input.hidden=value===undefined;input.required=!input.hidden;input.value=value??'';input.setCustomValidity('');
   input.oninput=()=>input.setCustomValidity('');
   $('talk-confirm').onsubmit=e=>{
     e.preventDefault();
     if(expected!==undefined&&input.value!==expected){input.setCustomValidity('Введите название комнаты без изменений');input.reportValidity();return;}
     if(!input.hidden&&!input.value.trim())return;
     dialog.close();submit(input.value);
   };
   dialog.showModal();
   if(!input.hidden)input.focus();
 }
 function filter(key){
   const q=$('talk-'+key).value.trim().toLocaleLowerCase('ru');
   const rows=$('talk-'+key).nextElementSibling.querySelectorAll('.talk-user');
   let matched=0;
   for(const row of rows){row.hidden=!row.firstElementChild.textContent.toLocaleLowerCase('ru').includes(q);if(!row.hidden)matched++;}
   $('talk-'+key+'-empty').hidden=!q||!!matched;
 }
 function refreshLater(id){
   clearTimeout(refreshTimer);
   refreshTimer=setTimeout(async()=>{
     if(id!==generation||!current||S.view!=='talk'||S.token!==owner)return;
     if(!document.hidden)try{
       const next=await adminMaintenanceApi('/api/admin/talk/state');
       if(id!==generation||S.view!=='talk')return;
       const changed=['accounts','rooms','releases'].some(key=>JSON.stringify(next[key].map(item=>[item.id,item.name,item.version]))!==JSON.stringify(current[key].map(item=>[item.id,item.name,item.version])));
       if(changed&&!$('talk').contains(document.activeElement)&&!$('talk-dialog')?.open){
         const top=$('talk').scrollTop;
         render(next);$('talk').scrollTop=top;return;
       }
       $('talk-metrics').innerHTML=metrics(next);
       $('talk-fresh').textContent='Обновлено в '+new Date().toLocaleTimeString('ru-RU')+' · каждые 15 секунд';
       if(!baseline){current.config=next.config;discardSettings();}
       else {current.config=next.config;checkConflict(next.config);}
       for(const row of $('talk').querySelectorAll('[data-online]')){
         const a=next.accounts.find(x=>x.id===row.dataset.online);
         row.textContent=a?accountStatus(a):'Данные изменились · обновите список';
       }
       for(const row of $('talk').querySelectorAll('[data-room-stats]')){
         const r=next.rooms.find(x=>x.id===row.dataset.roomStats);
         row.textContent=r?roomStatus(r):'Комната удалена';
       }
     }catch(e){if(id===generation)$('talk-fresh').textContent='Данные устарели · '+e.message;}
     if(id===generation)refreshLater(id);
   },15000);
 }
 const accountStatus=a=>(a.online?'В сети':'Был в сети '+date(a.lastSeen))+(a.banned?' · заблокирован':'')+(a.resetPending?' · ожидает новый ключ':'');
 const roomStatus=r=>r.online+' в сети · '+r.voice+' в голосе · '+r.messages+' сообщений';
 const $=id=>document.getElementById(id),escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const date=v=>v?new Date(v).toLocaleString('ru-RU'):'—';
 const api=(path='',body,method='POST')=>adminMaintenanceApi('/api/admin/talk'+path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 function status(message){$('talk-result').textContent=message;}
 async function action(path,body,method='POST'){
   const id=generation,snapshot={...drafts};
   try{
     status('Применяем…');await api(path,body,method);
     if(id!==generation)return;
     const keys=path==='/settings'?settingsKeys:body.action==='create'?['room-name']:path==='/releases/activate'?['release']:[];
     keys.forEach(key=>{if(drafts[key]===snapshot[key])delete drafts[key];});
     if(path==='/settings'&&!settingsKeys.some(k=>k in drafts))baseline=null;
     await load();if($('talk-result')&&S.view==='talk')status('Изменения сохранены');
   }catch(e){if(id===generation)status(e.message);}
 }
 const metrics=data=>`<dl class="wk-metadata"><div><dt>Приложение</dt><dd>${escape(data.version)} · сервис доступен</dd></div><div><dt>Участники</dt><dd>${data.online.length} в сети · ${data.online.filter(p=>p.voice).length} в голосе · ${data.online.filter(p=>p.sharing).length} показывают экран</dd></div><div><dt>Работает</dt><dd>${Math.floor(data.uptime/3600)} ч ${Math.floor(data.uptime/60)%60} мин · ${Math.round(data.memory/1024/1024)} МБ памяти</dd></div><div><dt>TURN</dt><dd>${data.turnConfigured?'Настроен · UDP / TCP / TLS':'Не настроен'}</dd></div></dl>`;
 function render(data){current=data;const config=data.config;
  $('talk').innerHTML=`<div class="voice-section"><header class="page-heading"><div><h2>KV9 Talk</h2><p>Общение: устройства, комнаты, голос и обновления</p></div><button id="talk-reload" class="ghost">Обновить данные</button></header><p id="talk-result" role="status" aria-live="polite"></p>
   <section class="card"><h3>Состояние сервиса</h3><div id="talk-metrics">${metrics(data)}</div><p>Сервер: <b>helpo.su/talk</b>. История и привязки хранятся отдельно от поддержки. <span id="talk-fresh">Показатели обновляются каждые 15 секунд.</span></p></section>
   <section class="card"><h3>Доступ и лимиты</h3><form id="talk-settings"><div class="voice-grid"><label class="voice-field">Участников в голосовой комнате<input id="talk-max-voice" type="number" min="2" max="8" value="${config.maxVoice}" required></label><label class="voice-field">Максимум комнат<input id="talk-max-rooms" type="number" min="3" max="100" value="${config.maxRooms}" required></label></div>${[['registrationsEnabled','Разрешить регистрацию новых устройств'],['maintenance','Обслуживание: временно не принимать входы'],['updatesEnabled','Автообновления: выдавать опубликованный релиз']].map(([key,label])=>`<label class="voice-field voice-toggle"><span>${label}</span><span class="voice-switch"><input type="checkbox" role="switch" id="talk-${key}" ${config[key]?'checked':''}><span class="voice-switch-track" aria-hidden="true"></span></span></label>`).join('')}<button class="save" type="submit">Сохранить настройки</button><button type="button" class="ghost" id="talk-settings-undo">Отменить изменения</button><p id="talk-settings-state" role="status"></p><button class="ghost" type="button" id="talk-settings-keep" hidden>Оставить мой вариант</button></form><p class="field-help">Обслуживание не завершает текущие разговоры. Снижение лимитов применяется к новым входам. При выключенных обновлениях установленное приложение продолжает работать.</p></section>
   <section class="card"><h3>Пользователи и устройства · ${data.accounts.length}</h3><p>Один аккаунт на HWID, ключ хранится на ПК. Сброс разрешает заменить ключ при следующем входе с тем же идентификатором.</p><input type="search" class="client-search" placeholder="Поиск по имени или устройству" aria-label="Поиск по имени или устройству" id="talk-accounts"><div class="talk-table">${data.accounts.length?data.accounts.map(a=>`<div class="talk-user"><div><b>${escape(a.name)}</b><small data-online="${escape(a.id)}">${escape(accountStatus(a))}</small><code>ПК ${escape(a.device)}</code></div><div class="talk-user-actions"><select aria-label="Действие с ${escape(a.name)}" data-account-select="${a.id}"><option value="kick">Завершить сеанс</option><option value="rename">Изменить ник</option><option value="${a.banned?'unban':'ban'}">${a.banned?'Разблокировать':'Заблокировать'}</option><option value="reset">Сбросить ключ устройства</option></select><button class="ghost" data-account="${a.id}">Применить</button></div></div>`).join(''):'<p>Пока нет зарегистрированных пользователей.</p>'}</div><p id="talk-accounts-empty" hidden>Совпадений нет</p></section>
   <section class="card"><h3>Комнаты</h3><form id="talk-create-room" class="voice-actions"><input id="talk-room-name" maxlength="40" required placeholder="Название новой комнаты" aria-label="Новая комната"><button class="save">Создать</button></form><input type="search" class="client-search" placeholder="Поиск по комнатам" aria-label="Поиск по комнатам" id="talk-rooms"><div class="talk-table">${data.rooms.map(r=>`<div class="talk-user"><div><b># ${escape(r.name)}</b><small data-room-stats="${escape(r.id)}">${escape(roomStatus(r))}</small></div><div class="talk-user-actions"><button class="ghost" data-rename-room="${r.id}">Переименовать</button>${r.id!=='general'?`<button class="danger" data-delete-room="${r.id}">Удалить</button>`:''}</div></div>`).join('')}</div><p id="talk-rooms-empty" hidden>Совпадений нет</p></section>
   <section class="card"><h3>Автообновления Windows</h3><p>Активный каталог: <b>${escape(config.activeRelease||'ещё не опубликован')}</b>. Клиенты проверяют подпись, скачивают архив в фоне и применяют его после перезапуска.</p><a class="ghost" href="https://helpo.su/talk/download/KV9-Talk-Setup.exe">Скачать приложение</a><form id="talk-release-form"><label class="voice-field">Подготовленный подписанный релиз<select id="talk-release">${data.releases.map(r=>`<option value="${r.id}" ${r.id===config.activeRelease?'disabled':''}>${escape(r.version)} · ${escape(date(Date.parse(r.publishedAt)))} · ${Math.round(r.size/1024/1024)} МБ${r.id===config.activeRelease?' · опубликован':''}</option>`).join('')}</select></label><button class="save" ${data.releases.some(r=>r.id!==config.activeRelease)?'':'disabled'}>Опубликовать для клиентов</button></form><p class="field-help">Панель принимает только заранее подписанные каталоги. Закрытый ключ подписи находится на компьютере сборки, не на сервере. Для новой версии подготовьте сборку и каталог, затем выберите её здесь.</p></section>
   <details class="card"><summary>Журнал управления</summary><ol class="kv9-history">${data.audit.map(a=>`<li><b>${escape(date(a.time))}</b><span>${escape(a.actor)} · ${escape(a.action)}</span><small>${escape(a.target)}</small></li>`).join('')}</ol></details><dialog id="talk-dialog" class="client-dialog" aria-labelledby="talk-dialog-title"><form id="talk-confirm"><h3 id="talk-dialog-title"></h3><label class="voice-field"><span id="talk-dialog-label"></span><input id="talk-entry"></label><div class="voice-actions"><button type="button" id="talk-dismiss" class="ghost" autofocus>Отмена</button><button type="submit" class="save">Подтвердить</button></div></form></dialog></div>`;
  $('talk-dismiss').onclick=()=>$('talk-dialog').close();
  $('talk-reload').onclick=load;
  for(const key of [...settingsKeys,'room-name','accounts','rooms','release']){
    const el=$('talk-'+key);
    if(key in drafts)el[el.type==='checkbox'?'checked':'value']=drafts[key];
    el.oninput=()=>{remember(key);if(key==='accounts'||key==='rooms')filter(key);};
  }
  filter('accounts');filter('rooms');checkConflict(config);
  $('talk-settings-undo').onclick=discardSettings;
  $('talk-settings-keep').onclick=()=>{baseline=settingsFrom(current.config);checkConflict(current.config);};
  $('talk-settings').onsubmit=e=>{
    e.preventDefault();
    const save=()=>action('/settings',{registrationsEnabled:$('talk-registrationsEnabled').checked,maintenance:$('talk-maintenance').checked,updatesEnabled:$('talk-updatesEnabled').checked,maxVoice:Number($('talk-max-voice').value),maxRooms:Number($('talk-max-rooms').value)},'PUT');
    if($('talk-maintenance').checked&&!current.config.maintenance)ask('Включить обслуживание?','Новые входы будут закрыты. Текущие разговоры продолжатся.',undefined,save);else save();
  };
  $('talk-create-room').onsubmit=e=>{e.preventDefault();action('/rooms',{action:'create',name:$('talk-room-name').value});};
  $('talk-release-form').onsubmit=e=>{e.preventDefault();const id=$('talk-release').value;if(id)ask('Опубликовать обновление?', $('talk-release').selectedOptions[0].textContent+' · все клиенты Talk',undefined,()=>action('/releases/activate',{id}));};
  $('talk').querySelectorAll('[data-account]').forEach(button=>button.onclick=()=>{
    const a=data.accounts.find(x=>x.id===button.dataset.account),select=button.parentElement.querySelector('select');
    const selected=select.value;
    ask(select.selectedOptions[0].textContent,selected==='rename'?'Новый ник':a.name,selected==='rename'?a.name:undefined,
      name=>action('/accounts',{id:a.id,action:selected,name:selected==='rename'?name:undefined}));
  });
  $('talk').querySelectorAll('[data-rename-room]').forEach(b=>b.onclick=()=>{
    const r=data.rooms.find(x=>x.id===b.dataset.renameRoom);
    ask('Переименовать комнату','Новое название',r.name,name=>action('/rooms',{id:r.id,action:'rename',name}));
  });
  $('talk').querySelectorAll('[data-delete-room]').forEach(b=>b.onclick=()=>{
    const r=data.rooms.find(x=>x.id===b.dataset.deleteRoom);
    ask('Удалить комнату и историю?','Для подтверждения введите «'+r.name+'»','',value=>action('/rooms',{id:r.id,action:'delete',confirm:value}),r.name);
  });
  refreshLater(generation);
 }
 async function load(){
   if(owner!==S.token){reset();owner=S.token;}
   const id=++generation;clearTimeout(refreshTimer);
   if(!current)$('talk').innerHTML='<div class="voice-section" role="status">Подключаемся к Talk…</div>';
   try{const response=await adminMaintenanceApi('/api/admin/talk/state');if(id===generation&&S.view==='talk')render(response);}
   catch(e){
     if(id!==generation)return;
     if(current){status(e.message);refreshLater(id);return;}
     $('talk').innerHTML=`<div class="voice-section" role="alert">${escape(e.message)} <button id="talk-retry" class="ghost">Повторить</button></div>`;
     $('talk-retry').onclick=load;
   }
 }
 return{open:load,pause,reset};
})();
