'use strict';
// Keep controls outside the list replaced by each status poll.
window.filterWorkspaceJobs = (list, jobs) => {
  let toolbar = list.previousElementSibling;
  if (!toolbar?.matches('[data-job-tools]')) {
    toolbar = document.createElement('div');
    toolbar.dataset.jobTools = '';
    toolbar.className = 'job-tools';
    toolbar.innerHTML = '<input type="search" aria-label="Поиск по заданиям" placeholder="Поиск по заданиям"><select aria-label="Статус задания"><option value="">Все задания</option><option value="active">В работе</option><option value="done">Завершены</option><option value="error">Ошибки</option><option value="uncertain">Нужна проверка</option></select><small aria-live="polite"></small>';
    list.before(toolbar);
  }
  const [query, state, count] = toolbar.children;
  const apply = () => {
    const term = query.value.trim().toLowerCase();
    let shown = 0;
    Array.from(list.children).forEach((row, i) => {
      if (!jobs[i]) return;
      const status = jobs[i].status;
      const group = status === 'uncertain' ? 'uncertain' : ['failed','error'].includes(status) ? 'error'
        : ['done','cancelled','skipped','ignored'].includes(status) ? 'done' : 'active';
      row.hidden = !!((state.value && group !== state.value) || !row.textContent.toLowerCase().includes(term));
      if (!row.hidden) shown++;
    });
    count.textContent = shown + ' из ' + jobs.length;
  };
  query.oninput = state.onchange = apply;
  apply();
};
