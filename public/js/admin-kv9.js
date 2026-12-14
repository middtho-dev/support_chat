'use strict';
window.Kv9Panel=(()=>{
  let generation=0, current=null, owner=null, draft=null, policyDraft=null;
  const $=id=>document.getElementById(id);
  function reset(){
    generation++; owner=null; current=draft=policyDraft=null;
    $('kv9-preview')?.close(); panel()?.replaceChildren();
  }
  function pause(){generation++;$('kv9-preview')?.close();}
  const panel=()=>document.getElementById('kv9');
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const date=value=>value?new Date(value).toLocaleString('ru-RU'):'Ещё не менялись';
  function notificationForm(items){return `<section class="card"><h3>Уведомления в приложении</h3><p>Сообщение для всех пользователей KV9_ 0.19.4 и новее. Открытые приложения проверяют уведомления каждые 30 секунд; остальные получат его при запуске, пока не истёк срок показа.</p><form id="kv9-notification-form"><div class="voice-grid"><label class="voice-field">Заголовок<input id="kv9-notification-title" maxlength="80" required autocomplete="off"></label><label class="voice-field">Срок показа<select id="kv9-notification-hours"><option value="1">1 час</option><option value="24">1 день</option><option value="72" selected>3 дня</option><option value="168">7 дней</option><option value="720">30 дней</option></select></label></div><label class="voice-field">Текст уведомления<textarea id="kv9-notification-body" maxlength="1200" rows="4" required></textarea><small>Обычный текст, до 1200 символов. Каждое уведомление показывается один раз на устройстве.</small></label><div class="voice-actions wk-form-footer"><button class="save" id="kv9-notification-send" type="submit">Предпросмотр</button><button type="button" class="ghost" id="kv9-clear">Очистить черновик</button><p role="status" aria-live="polite" id="kv9-notification-result"></p></div></form><dialog class="client-dialog" id="kv9-preview" aria-labelledby="kv9-preview-label"><h3 id="kv9-preview-label">Предпросмотр уведомления</h3><div class="client-message"><b id="kv9-preview-title"></b><p id="kv9-preview-body"></p></div><p id="kv9-audience"></p><div class="voice-actions"><button type="button" class="ghost" id="kv9-edit" autofocus>Вернуться</button><button type="button" class="save" id="kv9-publish">Отправить всем</button></div></dialog><details><summary>История уведомлений · ${items.length}</summary>${items.length?`<ol class="kv9-history">${items.map(n=>`<li><b>${escape(n.title)}</b><span class="kv9-message-text">${escape(n.body)}</span><small>${escape(date(n.createdAt))} · ${n.cancelledAt?'Отменено':Date.parse(n.expiresAt)<=Date.now()?'Срок истёк':'Активно до '+escape(date(n.expiresAt))}</small>${!n.cancelledAt&&Date.parse(n.expiresAt)>Date.now()?`<div class="voice-actions"><button type="button" class="danger" data-cancel-notification="${escape(n.id)}">Отменить показ</button></div>`:''}</li>`).join('')}</ol>`:'<p>Уведомлений пока нет.</p>'}</details></section>`;}
  function bindNotifications(){
    const form=$('kv9-notification-form'),dialog=$('kv9-preview'),result=$('kv9-notification-result');
    const title=$('kv9-notification-title'),body=$('kv9-notification-body'),hours=$('kv9-notification-hours');
    const read=()=>({title:title.value,body:body.value,hours:Number(hours.value),requestId:crypto.randomUUID()});
    if(draft){
      title.value=draft.title;body.value=draft.body;hours.value=draft.hours;
      result.textContent='Черновик восстановлен';
    }
    form.oninput=()=>{draft=read();result.textContent='Черновик сохранён до выхода';};
    $('kv9-clear').onclick=()=>{form.reset();draft=null;result.textContent='Черновик очищен';};
    $('kv9-edit').onclick=()=>dialog.close();
    form.onsubmit=event=>{
      event.preventDefault();
      if(!title.value.trim()||!body.value.trim()){result.textContent='Заполните заголовок и текст';return;}
      draft??=read();
      $('kv9-preview-title').textContent=draft.title.trim();
      $('kv9-preview-body').textContent=draft.body.trim();
      $('kv9-audience').textContent='Все пользователи KV9_ версии 0.19.4 и новее · '+hours.selectedOptions[0].textContent+' с момента публикации · один показ на устройстве';
      dialog.showModal();
    };
    async function update(button,send,message,submitted=null){
      const id=generation;
      if(button.disabled)return;
      button.disabled=true;
      try{
        await send();
        if(submitted&&draft===submitted)draft=null;
        if(id!==generation)return;
        if(submitted&&!draft)form.reset();
        result.textContent=message;
        const data=await adminMaintenanceApi('/api/admin/kv9');
        if(id!==generation)return;
        $('kv9-notifications').innerHTML=notificationForm(data.notifications||[]);
        bindNotifications();$('kv9-notification-result').textContent=message;
      }catch(error){if(id===generation)result.textContent=error.message;}
      finally{button.disabled=false;}
    }
    $('kv9-publish').onclick=()=>{
      const submitted=draft;
      if(!submitted)return;
      dialog.close();
      update($('kv9-notification-send'),()=>adminMaintenanceApi('/api/admin/kv9/notifications',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(submitted)
      }),'Уведомление опубликовано',submitted);
    };
    panel().querySelectorAll('[data-cancel-notification]').forEach(button=>button.onclick=()=>update(button,
      ()=>adminMaintenanceApi('/api/admin/kv9/notifications/'+encodeURIComponent(button.dataset.cancelNotification),{method:'DELETE'}),'Показ отменён'));
  }

  function render(data){
    current=data.policy;
    if(draft&&data.notifications?.some(n=>n.requestId===draft.requestId))draft=null;
    const release=data.release;
    panel().innerHTML=`<div class="voice-section"><header class="page-heading control-settings-head"><div><h2>KV9<span class="kv9-mark">_</span></h2><p>Windows-клиент: подписки и обновления</p></div><button type="button" id="kv9-reload" class="ghost">Обновить данные</button></header>
      <div id="kv9-notifications">${notificationForm(data.notifications||[])}</div><section class="card"><h3>Подписки по доменам</h3><label class="voice-field voice-toggle"><span>Принимать подписки только с разрешённых доменов</span><span class="voice-switch"><input type="checkbox" role="switch" id="kv9-enabled" ${current.enabled?'checked':''}><span class="voice-switch-track" aria-hidden="true"></span></span></label><p class="wk-note">Домен разрешает также свои поддомены. Например, <b>kv9.ru</b> разрешает <b>sub.kv9.ru</b>. Адреса самих VPN-серверов этим списком не ограничиваются.</p><label class="voice-field" for="kv9-domains">Разрешённые домены — по одному на строку<textarea id="kv9-domains" rows="5" spellcheck="false" placeholder="kv9.ru\nkv9.org">${escape(current.domains.join('\n'))}</textarea></label><p class="wk-note">Без https://, путей и звёздочек. При включённом ограничении ручной импорт VLESS и JSON недоступен. Уже сохранённые сторонние подписки также перестанут подключаться.</p><div class="voice-actions wk-form-footer"><button type="button" class="save" id="kv9-save">Сохранить изменения</button><button type="button" id="kv9-revert" class="ghost">Отменить изменения</button><p id="kv9-result" role="status" aria-live="polite">${current.enabled?'Ограничение включено':'Ограничение выключено'} · ревизия ${current.revision}</p></div><p class="field-help">Клиенты получают настройки при запуске и в течение пяти минут. Без сети используют последнюю полученную политику. Требуется KV9_ 0.19.3 или новее.</p></section>
      <section class="card"><h3>Публикация клиента</h3>${release?`<dl class="wk-metadata"><div><dt>Версия</dt><dd>${escape(release.version)}</dd></div><div><dt>Опубликована</dt><dd>${escape(date(release.publishedAt))}</dd></div><div><dt>Каталог действует до</dt><dd>${escape(date(release.expiresAt))}</dd></div><div><dt>Компоненты</dt><dd>${escape(release.files)} файлов · приложение, ядро, правила</dd></div></dl><p>${escape(release.notes||'')}</p>${/^https:\/\/helpo\.su\/kv9\/updates\/downloads\/KV9-Setup-v[0-9.]+\.exe$/.test(release.installer||'')?`<a class="ghost" href="${escape(release.installer)}">Скачать установщик</a>`:''}<p>Клиенты получают только изменённые компоненты. Новые сборки публикуются с проверяемой подписью; загрузка произвольного EXE через панель недоступна.</p>`:'<p role="status">Каталог релиза пока недоступен.</p>'}</section>
      <details class="card"><summary>История изменений</summary>${current.history.length?`<ol class="kv9-history">${current.history.slice(0,20).map(item=>`<li><b>${escape(date(item.at))}</b><span>${escape(item.actor)} · ${item.after.enabled?'включено':'выключено'}</span><span>${escape(item.after.domains.join(', ')||'Список пуст')}</span><small>До: ${item.before.enabled?'включено':'выключено'} · ${escape(item.before.domains.join(', ')||'Список пуст')}</small></li>`).join('')}</ol>`:'<p>Изменений пока нет.</p>'}</details></div>`;
    $('kv9-reload').onclick=open;
    const enabled=$('kv9-enabled'),domains=$('kv9-domains'),result=$('kv9-result');
    const apply=()=>{
      enabled.checked=policyDraft?.enabled??current.enabled;
      domains.value=policyDraft?.domains??current.domains.join('\n');
      const conflict=policyDraft&&policyDraft.revision!==current.revision;
      $('kv9-save').disabled=!policyDraft||!!conflict;
      $('kv9-revert').disabled=!policyDraft;
      if(conflict){
        result.textContent='На сервере уже другая версия. Ограничение '+(current.enabled?'включено':'выключено')+'. Домены — '+(current.domains.join(', ')||'список пуст')+'. ';
        const accept=document.createElement('button');accept.type='button';accept.className='ghost';accept.textContent='Оставить мой вариант';
        accept.onclick=()=>{policyDraft.revision=current.revision;apply();};result.append(accept);
      }else result.textContent=policyDraft?'Есть несохранённые изменения':'Версия '+current.revision;
    };
    $('kv9-revert').onclick=()=>{policyDraft=null;apply();};
    enabled.oninput=domains.oninput=()=>{
      policyDraft={enabled:enabled.checked,domains:domains.value,revision:policyDraft?.revision??current.revision};
      if(policyDraft.revision===current.revision){$('kv9-save').disabled=false;$('kv9-revert').disabled=false;result.textContent='Есть несохранённые изменения';}
    };
    apply();$('kv9-save').onclick=save;bindNotifications();
  }
  async function open(){if(owner!==S.token){reset();owner=S.token;}const id=++generation;panel().innerHTML='<div class="voice-section" role="status">Загружаю настройки KV9_…</div>';try{const data=await adminMaintenanceApi('/api/admin/kv9');if(id===generation&&S.view==='kv9')render(data);}catch(error){if(id===generation)panel().innerHTML=`<div class="voice-section" role="alert">${escape(error.message)} <button type="button" id="kv9-retry" class="ghost">Повторить</button></div>`;document.getElementById('kv9-retry')?.addEventListener('click',open);}}
  async function save(){
    const form=policyDraft,id=generation;
    if(!form||form.revision!==current.revision)return;
    const button=$('kv9-save'),result=$('kv9-result');
    button.disabled=true;result.textContent='Сохраняю…';
    try{
      const data=await adminMaintenanceApi('/api/admin/kv9/policy',{method:'PUT',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...form,domains:form.domains.split(/\r?\n/).map(v=>v.trim()).filter(Boolean)})});
      if(form===policyDraft)policyDraft=null;
      if(id===generation){
        if(policyDraft)policyDraft.revision=data.policy.revision;
        await open();
        if(!policyDraft&&$('kv9-result'))$('kv9-result').textContent='Изменения сохранены';
      }
    }catch(error){
      if(id===generation){button.disabled=false;result.textContent=error.message;if(/уже изменены/i.test(error.message))await open();}
    }
  }
  return {open,pause,reset};
})();
