'use strict';
// Each new tool registers one section here and provides its own panel and API.
window.AdminShell = (() => {
  const modules = [
    { id: 'home', label: 'Обзор', icon: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z' },
    { id: 'chat', label: 'Поддержка', description: 'Диалоги с клиентами, сообщения и история обращений.', icon: 'M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z' },
    { id:'kv9',label:'KV9_',description:'Windows-клиент: подписки, домены и публикации.',manager:true,icon:'M4 3h16v12H4zM8 21h8M12 15v6M8 7l3 3 5-5' },
    {id:'talk',label:'Talk',description:'Голос, комнаты, устройства и автообновления.',manager:true,icon:'M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4zM8 10h8M8 14h5'},
    { id: 'frp', label: 'FRP', description: 'Удалённый доступ, веб-интерфейсы и управление FRP.', manager: true, icon: 'M3 4h18v12H3zM8 21h8M12 16v5M6 8h2M6 12h4' },
    { id: 'voice', label: 'Голосовые', description: 'Расшифровка голосовых Telegram и оформление текста через OpenAI.', manager: true, icon: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8' },
    { id: 'editor', label: 'Редактор', description: 'Оформление исходящих сообщений Telegram Business.', manager: true, icon: 'M12 20h9M4 16l12-12 4 4-12 12H4z' },
    { id: 'video', label: 'Видео', description: 'Ролики Telegram по ссылке.', manager: true, icon: 'M3 4h18v16H3zM10 8l6 4-6 4z' },
    { id: 'lampac', label: 'Lampac', description: 'Медиасервер, TorrServer, буфер и сетевые настройки.', manager: true, icon: 'M3 4h18v14H3zM10 8l5 3-5 3zM8 22h8' },
    { id: 'templates', parent:'chat', label: 'Шаблоны', description: 'Готовые ответы для поддержки. Сохраняются в этом браузере.', icon: 'M5 3h14v18H5zM8 8h8M8 12h8M8 16h5' },
    { id: 'support-settings',label:'Настройки поддержки',parent:'chat',manager:true },
    { id: 'support-queue',label:'Очередь доставки',parent:'chat' },
    { id: 'support-status',label:'Состояние поддержки',parent:'chat' },
    { id: 'settings', label: 'Система', description: 'Состояние сервера, диск и резервные копии.', icon: 'M4 7h16M4 17h16M8 4v6M16 14v6' }
  ];
  const icon = m => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${m.icon}"/></svg>`;
  document.querySelector('.rail').innerHTML = modules.filter(m=>!m.parent).map(m => `<button type="button" class="navbtn" data-view="${m.id}" aria-label="${m.label}" title="${m.label}" ${m.manager ? 'hidden' : ''}>${icon(m)}<span>${m.label}</span></button>`).join('');
  const dock = [modules[0], modules[1], {id:'support-queue',label:'Очередь',icon:'M4 6h16M4 12h10M4 18h6M16 17l2 2 4-5'},
    {id:'more',label:'Все разделы',icon:'M3 5h18M3 12h18M3 19h18'}];
  document.querySelector('.rail').innerHTML += `<div class="workspace-dock">${dock.map(m=>`<button type="button" data-dock="${m.id}">${icon(m)}<span>${m.label}</span></button>`).join('')}</div>`;
  let current, cache={}, timer=null, busy=false, generation=0, identity='', mounted='', controller=null;
  const sources={kv9:'/api/admin/kv9',talk:'/api/admin/talk/state',firmware:'/api/admin/frp/firmware',editor:'/api/admin/editor',video:'/api/admin/video',health:'/api/admin/health',frp:'/api/admin/frp',voice:'/api/admin/voice',lampac:'/api/admin/lampac',torrents:'/api/admin/lampac/torrents',devices:'/api/admin/lampac/devices'};
  const number=n=>Number.isFinite(Number(n))?Number(n):0;
  const bytes=n=>Number.isFinite(Number(n))?(Number(n)/1073741824).toLocaleString('ru-RU',{maximumFractionDigits:1})+' ГиБ':'—';
  function cardData(key) {
    const entry=cache[key];
    if(!entry)return {state:'unknown',label:'Проверяется',details:[]};
    if(entry.error&&!entry.data)return {state:'error',label:'Нет данных',details:[entry.error],at:entry.at};
    const d=entry.data, result={state:'ok',label:'Работает',details:[],at:entry.at};
    if(key==='kv9'){result.label='Данные получены';result.details=['Доменов: '+(d.policy?.domains?.length??'—'),'Версия: '+(d.release?.version||'—')];}
    if(key==='talk'){result.label=d.config?.maintenance?'Обслуживание':'Данные получены';result.details=['В сети: '+(d.online?.length??'—'),'Комнат: '+(d.rooms?.length??'—')];}
    if(key==='firmware'){result.label=d.busy?'В работе':'Данные получены';result.details=['Заданий: '+(d.jobs?.length??'—')];}
    if(key==='health')result.details=['Версия '+(d.version && d.version!=='unknown' ? d.version : '—'),'Без перезапуска: '+Math.floor(number(d.uptime)/3600)+' ч '+Math.floor(number(d.uptime)%3600/60)+' мин','Подключений: '+number(d.realtime?.connectedClients)];
    if(key==='frp'){result.state=d.monitoringError||d.error?'error':d.running?'ok':'warning';result.label=d.monitoringError?'Мониторинг недоступен':d.running?'Запущен':'Остановлен';result.details=['Клиенты в сети: '+(d.monitoringError?'—':(d.clients||[]).filter(x=>x.online).length),'Туннели: '+(d.devices||[]).length,'Версия '+(d.version && d.version!=='unknown' ? d.version : '—'),d.monitoringError||d.error].filter(Boolean);}
    if(key==='editor'){result.state=d.transportError?'error':d.config?.enabled?'ok':'disabled';result.label=d.transportError?'Нет связи':d.config?.enabled?(d.busy?'Обрабатывает':'Включён'):'Выключен';result.details=['Сегодня: '+number(d.today)+' / '+number(d.config?.dailyLimit), 'Аккаунтов: '+String(d.config?.ownerIds||'').split(/[\s,;]+/).filter(Boolean).length,d.transportError].filter(Boolean);}
    if(key==='video'){result.state=d.error?'error':d.config?.enabled?'ok':'disabled';result.label=d.error?'Ошибка':d.config?.enabled?'Включён':'Выключен';result.details=[d.bot?'@'+d.bot.username:'Бот не подключён','В очереди: '+(d.jobs||[]).filter(j=>['queued','downloading','sending'].includes(j.status)).length,d.error].filter(Boolean);}
    if(key==='voice'){const jobs=d.jobs||[];result.state=d.error?'error':d.config?.enabled?'ok':'disabled';result.label=d.error?'Ошибка':d.config?.enabled?(d.busy?'Обрабатывает':'Ожидает задания'):'Выключен';result.details=['Сегодня: '+Math.ceil(number(d.todaySeconds)/60)+' / '+number(d.config?.dailyMinutes)+' мин','В последних 30 заданиях: '+jobs.filter(j=>['pending','ready','sending','cleanup'].includes(j.status)).length+' незавершённых, '+jobs.filter(j=>['failed','uncertain'].includes(j.status)).length+' с ошибками','VPN: '+(d.config?.vpnEnabled?(d.vpn?.running?'запущен':'не запущен'):'выключен'),d.error].filter(Boolean);}
    if(key==='lampac'){result.state=d.healthy?'ok':'error';result.label=d.healthy?'Доступен':d.service?.ActiveState==='active'?'HTTP недоступен':'Остановлен';result.details=['Версия '+(d.version && d.version!=='unknown' ? d.version : '—'),'Память: '+bytes(d.service?.MemoryCurrent),'Автозапуск: '+(d.service?.UnitFileState==='enabled'?'да':'нет')];}
    if(key==='torrents'){const list=d.torrents||[];result.details=['Торрентов: '+list.length,'Работают: '+list.filter(t=>t.stat===3).length,'Буфер: '+bytes(list.reduce((n,t)=>n+number(t.loaded_size),0)),'Загрузка: '+(list.reduce((n,t)=>n+number(t.download_speed),0)/1048576).toFixed(1)+' МиБ/с'];}
    if(key==='devices'){const list=d.devices||[],pending=list.filter(x=>x.enabled===0).length;result.state=pending?'warning':'ok';result.label=pending?'Ожидают активации: '+pending:'Подключены к Workspace';result.details=['Установок Lampa: '+list.length,'Недавно в сети: '+list.filter(x=>Date.now()/1000-x.last<90).length,'Профилей ждут применения: '+list.filter(x=>x.applied<x.revision).length];}
    if(entry.error){result.state="error";result.label="Данные устарели";result.details.push(entry.error);}
    return result;
  }
  function paint(){
    if(!current)return;const state=current;
    const open=state.tickets.filter(t=>t.status==='open').length,unread=state.tickets.filter(t=>t.unread_count>0).length;
    const cards=[['health','Рабочая панель','settings']];
    if(state.permissions.canManageSettings)cards.push(['kv9','KV9_','kv9'],['talk','Talk','talk'],['firmware','Прошивки FRP','frp'],['editor','Редактор сообщений','editor'],['video','Видео Telegram','video'],['frp','FRP · удалённый доступ','frp'],['voice','Голосовые Telegram','voice'],['lampac','Lampac','lampac'],['torrents','TorrServer','lampac'],['devices','Устройства Lampa','lampac']);
    const h=cache.health?.data,tg=h?.telegram,m=h?.maintenance;
    const special=[],blocked=number(tg?.closures?.blocked);
    if(tg){const backlog=['pendingIncomingMessages','pendingMessages','pendingCustomerReplies'].reduce((n,k)=>n+number(tg.delivery?.[k]),number(tg.closures?.pending)),ok=tg.configured&&tg.enabled&&tg.connected&&(tg.mode!=='private'||tg.polling?.owner);special.push({at:cache.health.at,title:'Telegram поддержки',target:'support-queue',state:blocked?'error':tg.enabled?(ok&&!backlog?'ok':'warning'):'disabled',label:blocked?'Заблокировано закрытий: '+blocked:!tg.configured?'Не настроен':!tg.enabled?'Выключен':ok?(backlog?'В очереди: '+backlog:'На связи'):'Нет связи',details:['Очередь доставки: '+backlog,'Ошибки медиа: '+number(tg.delivery?.mediaFailures),tg.transport?.mode==='webhook'?'Webhook: входящих '+number(tg.transport.pending):'Конфликты polling: '+number(tg.polling?.conflicts)]});}
    if(m){special.push({at:cache.health.at,title:'Диск и резервные копии',target:'settings',state:m.healthy?'ok':'warning',label:m.healthy?'В норме':'Требует внимания',details:['Диск занят: '+(m.disk?.usedPercent??'—')+'%','Свободно: '+bytes(m.disk?.freeBytes),'Последняя копия: '+(m.workspaceBackup?.lastSuccessAt?new Date(m.workspaceBackup.lastSuccessAt).toLocaleString('ru-RU'):m.lastBackupAt?new Date(m.lastBackupAt).toLocaleString('ru-RU'):'нет данных'),m.workspaceBackup?.healthy?(m.workspaceBackup.external?'Есть внешняя копия':'Копии на этом сервере · внешняя не настроена'):m.workspaceBackup?.configured?'Общая копия требует внимания':m.backupInProgress?'Создаётся копия поддержки':m.backupOverdue?'Копия поддержки просрочена':m.lastBackupError].filter(Boolean)});}
    if(!tg)special.push({...cardData('health'),state:'unknown',label:'Нет данных',title:'Telegram поддержки',target:'support-queue',details:[cache.health?.error||'Ожидаем состояние бота']});
    if(!m)special.push({...cardData('health'),state:'unknown',label:'Нет данных',title:'Диск и резервные копии',target:'settings',details:[cache.health?.error||'Ожидаем состояние обслуживания']});
    special.sort((a,b)=>a.target.localeCompare(b.target));
    if(cache.health?.error)special.forEach(c=>{c.state='error';c.label=h?'Данные устарели':'Нет данных';});
    const items=cards.map(([key,title,target])=>({...cardData(key),title,target})).concat(special),issues=items.filter(c=>['warning','error'].includes(c.state));
    const root=document.getElementById('home'), signature=String(state.permissions.canManageSettings);
    if(mounted!==signature){
      root.innerHTML=`<div class="section shell-home">
        <div class="ws-heading"><div><h2>Обзор сервисов</h2><small id="overview-freshness"></small></div><button class="ghost" data-overview-refresh>Обновить</button></div>
        <div class="ws-strip">
          <button data-module-target="chat">Открыто<strong id="overview-open"></strong></button>
          <button data-module-target="chat">Не прочитано<strong id="overview-unread"></strong></button>
          <div>Проблемы<strong id="overview-issues"></strong></div>
        </div>
        <div id="overview-alert-detail" role="status"></div>
        <div class="ws-backup"><b>Последняя копия</b><span id="overview-backup"></span></div>
        <div class="ws-strip ws-host">${['CPU','RAM','Диск','Без перезапуска'].map((name,i)=>`<div>${name}<strong id="ws-value-${i}"></strong>${i<3?`<meter aria-label="${name}" min="0" max="100" id="ws-meter-${i}"></meter>`:''}</div>`).join('')}</div>
        <small id="ws-sample"></small>
        <div class="ws-services">${items.map((c,i)=>`<details class="ws-service"><summary><b>${esc(c.title)}</b><span id="overview-status-${i}"></span></summary>
          <ul id="overview-details-${i}"></ul><footer><small id="overview-time-${i}"></small><button class="ghost" data-module-target="${c.target}">Открыть ↗</button></footer></details>`).join('')}</div>
      </div>`;
      mounted=signature;
    }
    const text=(id,value)=>{const el=document.getElementById(id);if(el.textContent!==String(value))el.textContent=value;};
    text('overview-open',open);text('overview-unread',unread);text('overview-issues',issues.length);
    const alerts=document.getElementById('overview-alert-detail');
    const rows=issues.map(c=>`<button data-module-target="${blocked&&c.target==='support-queue'?'blocked':c.target}"><b>${esc(c.title)}</b><span>${esc(c.label)} ↗</span></button>`).join('');
    if(alerts.innerHTML!==rows)alerts.innerHTML=rows;
    const metrics=h?.hostMetrics,backup=m?.workspaceBackup?.lastSuccessAt||m?.lastBackupAt;
    text('overview-backup',backup?new Date(backup).toLocaleString('ru-RU'):m?.backupOverdue?'Просрочена':'Нет данных');
    [metrics?.cpuPercent,metrics?.memoryPercent,m?.disk?.usedPercent].forEach((value,i)=>{
      const known=value!=null&&Number.isFinite(Number(value));
      text('ws-value-'+i,known?Math.round(value)+'%':'—');
      const meter=document.getElementById('ws-meter-'+i);
      meter.hidden=!known;
      if(known)meter.value=value;
    });
    const uptime=metrics?.uptimeSeconds;
    text('ws-value-3',Number.isFinite(uptime)?(uptime>=86400?Math.floor(uptime/86400)+' д ':'')+Math.floor(uptime%86400/3600)+' ч '+Math.floor(uptime%3600/60)+' мин':'—');
    text('ws-sample',(cache.health?.error?'Данные устарели · ':'')+(cache.health?.at?'Сервер · '+new Date(cache.health.at).toLocaleTimeString('ru-RU'):'Нет данных сервера'));
    const last=Math.max(0,...Object.values(cache).map(c=>c.checkedAt||c.at||0));
    text('overview-freshness',busy?'Проверяем сервисы…':document.hidden?'Автообновление при возвращении на вкладку':`Автообновление · каждые 15 секунд${last?' · Проверено '+new Date(last).toLocaleTimeString('ru-RU'):''}`);
    const refreshButton=root.querySelector('[data-overview-refresh]');refreshButton.setAttribute('aria-busy',String(busy));
    items.forEach((c,i)=>{const status=document.getElementById('overview-status-'+i);status.className='service-status '+c.state;text(status.id,c.label);const details=document.getElementById('overview-details-'+i),html=c.details.map(d=>`<li>${esc(d)}</li>`).join('')||'<li>Ожидаем ответ сервиса…</li>';if(details.innerHTML!==html)details.innerHTML=html;text('overview-time-'+i,c.at?'Данные: '+new Date(c.at).toLocaleTimeString('ru-RU'):'Ещё не обновлялись');});
  }
  function stop(){generation++;controller?.abort();controller=null;busy=false;clearInterval(timer);timer=null;}
  async function refresh(){
    if(busy||!current?.token||current.view!=='home'||document.hidden)return;
    busy=true;controller=new AbortController();const g=generation,token=current.token,keys=current.permissions.canManageSettings?Object.keys(sources):['health'];paint();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]);
    const results=await Promise.allSettled(keys.map(async key=>{const r=await fetch(sources[key],{headers:{'x-admin-token':token},signal,cache:'no-store'});if(!r.ok)throw Error(r.status===403?'Нет доступа':r.status===503?'Сервис не настроен':'Сервис не отвечает ('+r.status+')');return r.json();}));
    if(g!==generation)return;
    results.forEach((r,i)=>{const key=keys[i];cache[key]=r.status==='fulfilled'?{data:r.value,at:Date.now(),checkedAt:Date.now()}:{...cache[key],error:r.reason?.name==='TimeoutError'?'Истекло время ожидания':r.reason?.message||'Нет связи',checkedAt:Date.now()};});busy=false;controller=null;paint();
  }
  function reset(){document.getElementById('workspace-picker')?.close?.();stop();cache={};identity='';mounted='';current=null;document.getElementById('home').innerHTML='';}
  function render(state){
    const next=String(state.token||'')+':'+!!state.permissions.canManageSettings;if(next!==identity){reset();identity=next;}
    current=state;
    const allowed=modules.filter(m=>!m.manager||state.permissions.canManageSettings);
    document.querySelectorAll('.navbtn').forEach(b=>{b.hidden=!allowed.some(m=>m.id===b.dataset.view);});
    const active=state.view==='support-queue'?state.view:modules.find(m=>m.id===state.view)?.parent||state.view;
    const selected=dock.some(m=>m.id===active)?active:'more';
    document.querySelectorAll('[data-dock]').forEach(b=>b.setAttribute('aria-current',b.dataset.dock===selected?'page':'false'));
    if(state.view==='home'&&state.token){paint();if(!timer){refresh();timer=setInterval(refresh,15000);}}
    else stop();
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden){stop();if(current?.view==='home')paint();}else if(current)render(current);});
  window.addEventListener('online',()=>refresh());
  window.addEventListener('focus',()=>refresh());
  document.getElementById('home').addEventListener('click',e=>{if(e.target.closest('[data-overview-refresh]'))refresh();});
  document.getElementById('home').addEventListener('click', e => { const target = e.target.closest('[data-module-target]'); if (!target)return;
    if(target.dataset.moduleTarget==='blocked'){setView('support-queue');window.SupportQueue.open('blocked');}
    else setView(target.dataset.moduleTarget); });
  return { modules, render, reset };
})();
