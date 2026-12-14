import{c as e,g as t,h as n,l as r,m as i,n as a,r as o,s,t as c,v as l,y as u}from"./index-lQ5rIDFW.js";import{Dt as d,J as f,S as p,X as m,Z as h,b as g,h as _,nt as v,ot as y,v as b,zt as x}from"./core-mcp-llm-85MEsxRF.js";import{a as S,i as C,n as w,r as T,t as E}from"./shared-Baa8pxOS.js";var D=`active`;function O(e){let n=t(),r=d(),i=a(e),o=!!i?.isThinking,s=i?.thought??``,c=r.renderThinking?s.length>90?`…${s.slice(-90)}`:s||n.sessions.card.agentThinking:i?.phase===`executing_tools`&&i.activeTool?`${i.activeTool}...`:n.sessions.card.agentThinking,l=i?.phase===`executing_tools`?`${n.sessions.card.executingTools} (${i.activeTool??`tool`})`:n.sessions.card.agentThinking;return`
    <div data-thinking-pill="${e}" class="${o?`mt-2.5 flex`:`hidden`} items-center gap-2 rounded-lg border border-primary/25 bg-primary/10 px-2.5 py-1.5 text-xs text-primary transition-all">
      <span class="relative flex h-2 w-2 shrink-0">
        <span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75"></span>
        <span class="relative inline-flex h-2 w-2 rounded-full bg-primary"></span>
      </span>
      <span data-thinking-phase="${e}" class="shrink-0 font-semibold">${l}:</span>
      <span data-thinking-text="${e}" class="truncate font-mono text-[11px] text-text-secondary">${c.replace(/</g,`&lt;`)}</span>
    </div>
  `}function k(e){let n=document.querySelector(`[data-thinking-pill="${e}"]`);if(!n)return;let r=t(),i=d(),o=a(e);if(!o?.isThinking){n.classList.add(`hidden`),n.classList.remove(`flex`);return}n.classList.remove(`hidden`),n.classList.add(`flex`);let s=n.querySelector(`[data-thinking-phase="${e}"]`),c=n.querySelector(`[data-thinking-text="${e}"]`);if(s&&(s.textContent=o.phase===`executing_tools`?`${r.sessions.card.executingTools} (${o.activeTool??`tool`}):`:`${r.sessions.card.agentThinking}:`),c){if(i.renderThinking){let e=o.thought.trim();c.textContent=e.length>90?`…${e.slice(-90)}`:e||r.sessions.card.agentThinking}else c.textContent=o.phase===`executing_tools`&&o.activeTool?`${o.activeTool}...`:r.sessions.card.agentThinking}}function A(e){let r=t(),a=e.id??0,s=o(a),c=e.status===x.COMPLETED||e.status===x.BUDGET_EXCEEDED,d=s?x.RUNNING:e.status,f=e.maxTurns>0?Math.min(100,Math.round(e.turnsUsed/e.maxTurns*100)):0;return`
    <article
      data-session-card="${a}"
      class="group relative flex flex-col justify-between rounded-xl border border-border-default bg-bg-card p-5 transition hover:border-primary/40 hover:bg-bg-elevated/60"
    >
      <div>
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="rounded-md px-2 py-0.5 text-[11px] font-semibold ${C(d)}">
                ${l(d)}
              </span>
              <span class="rounded-md border border-border-default bg-bg-app px-2 py-0.5 font-mono text-[11px] text-text-secondary">
                ${e.skill}
              </span>
              <span class="inline-flex items-center gap-1 text-xs text-text-muted" title="${e.workspacePath||``}">
                ${u(`folder-open`,`h-3.5 w-3.5 text-primary`)}
                <span>${e.workspaceName}</span>
                ${e.workspacePath?`<span class="font-mono text-[10px] text-text-muted">(${e.workspacePath})</span>`:``}
              </span>
            </div>
            <a href="#/sessions/${a}" class="mt-2 block font-display text-base font-bold text-text-primary transition group-hover:text-primary">
              ${e.title}
            </a>
            <p class="mt-1 line-clamp-2 text-xs text-text-secondary">${e.goal}</p>
          </div>

          <div class="flex items-center gap-1.5">
            ${c&&!s?`<button data-reopen-session="${a}" class="rounded-lg border border-border-default bg-bg-app px-2.5 py-1.5 text-xs font-medium text-text-secondary transition hover:border-primary/40 hover:text-primary" title="${r.common.reopen}">
                    ${r.common.reopen}
                  </button>`:``}
            <button
              data-reset-session="${a}"
              class="rounded-lg border border-border-default bg-bg-app p-1.5 text-text-muted transition hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-400"
              title="${r.common.restartFromScratch}"
            >
              ${u(`arrow-path`,`h-4 w-4`)}
            </button>
            <button
              data-delete-session="${a}"
              class="rounded-lg border border-border-default bg-bg-app p-1.5 text-text-muted transition hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-500"
              title="${r.common.delete}"
            >
              ${u(`trash`,`h-4 w-4`)}
            </button>
          </div>
        </div>

        ${O(a)}
      </div>

      <div class="mt-4 border-t border-border-subtle pt-3">
        <div class="mb-1.5 flex items-center justify-between text-xs text-text-muted">
          <span>${i(r.sessions.card.turnsCount,{turns:e.turnsUsed,maxTurns:e.maxTurns,used:e.turnsUsed,max:e.maxTurns,tokens:(e.tokensUsed||0).toLocaleString()})}</span>
          <span class="font-mono text-[11px]">${n(e.updated)}</span>
        </div>
        <div class="h-1.5 w-full overflow-hidden rounded-full bg-bg-app" aria-label="${r.sessions.card.progressAria}">
          <div class="h-full rounded-full bg-gradient-to-r from-primary to-accent transition-all duration-300" style="width: ${f}%"></div>
        </div>
      </div>
    </article>
  `}async function j(n,a){await p();let[o,l]=await Promise.all([v(),h()]),d=t(),C=b(),O=_(),k=o.filter(e=>e.status!==x.COMPLETED&&e.status!==x.BUDGET_EXCEEDED),j=o.filter(e=>e.status===x.COMPLETED||e.status===x.BUDGET_EXCEEDED),M=D===`active`?k:j;n.innerHTML=`
    <div class="flex min-h-screen bg-bg-app text-text-primary">
      ${T(`sessions`)}

      <div class="flex flex-1 flex-col">
        <header class="flex items-center justify-between border-b border-border-default bg-bg-app/85 px-8 py-5 backdrop-blur">
          <div>
            <p class="text-xs uppercase tracking-[0.2em] text-primary">${d.sessions.eyebrow}</p>
            <h1 class="font-display text-2xl font-bold text-text-primary">${d.sessions.title}</h1>
          </div>
          <div class="flex items-center gap-2.5">
            <button id="link-workspace-btn" class="inline-flex items-center gap-2 rounded-lg border border-border-default bg-bg-card px-3.5 py-2 text-xs font-semibold text-text-primary transition hover:border-primary/40 hover:bg-bg-elevated" title="${O||``}">
              ${u(`folder-open`,`h-4 w-4 text-primary`)}
              <span>${C?`${d.sessions.workspaceLinked}: ${C.name}${O?` (${O})`:``}`:d.sessions.selectWorkspaceBtn}</span>
            </button>
            <button id="new-session-btn" class="inline-flex items-center gap-2 rounded-lg border border-border-default bg-bg-card px-3.5 py-2 text-xs font-semibold text-text-primary transition hover:border-primary/40 hover:bg-bg-elevated">
              ${u(`plus`,`h-4 w-4`)}
              <span>${d.sessions.newSession}</span>
            </button>
            ${w()}
            <button id="theme-toggle" class="rounded-lg border border-border-default bg-bg-card p-2 text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary" title="${d.common.toggleTheme}">
              ${u(`sun-moon`,`h-4 w-4`)}
            </button>
          </div>
        </header>

        <main class="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-8 py-7">
          <section class="rounded-2xl border border-primary/25 bg-gradient-to-r from-primary/10 via-bg-card to-accent/10 p-6">
            <h2 class="font-display text-xl font-bold text-text-primary">${d.sessions.heroTitle}</h2>
            <p class="mt-1 max-w-3xl text-sm text-text-secondary">${d.sessions.heroSubtitle}</p>
          </section>

          <section class="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div class="rounded-xl border border-border-default bg-bg-card p-4">
              <p class="text-xs font-medium text-text-muted">${d.sessions.stats.activeSessions}</p>
              <p class="mt-2 font-display text-2xl font-bold text-primary">${l.activeSessions}</p>
              <p class="mt-1 text-xs text-text-secondary">${d.sessions.stats.activeSessionsDetail}</p>
            </div>
            <div class="rounded-xl border border-border-default bg-bg-card p-4">
              <p class="text-xs font-medium text-text-muted">${d.sessions.stats.pendingApprovals}</p>
              <p class="mt-2 font-display text-2xl font-bold text-warning">${l.pendingApprovals}</p>
              <p class="mt-1 text-xs text-text-secondary">${d.sessions.stats.pendingApprovalsDetail}</p>
            </div>
            <div class="rounded-xl border border-border-default bg-bg-card p-4">
              <p class="text-xs font-medium text-text-muted">${d.sessions.stats.engramMemories}</p>
              <p class="mt-2 font-display text-2xl font-bold text-accent">${l.engramMemories}</p>
              <p class="mt-1 text-xs text-text-secondary">${d.sessions.stats.engramMemoriesDetail}</p>
            </div>
          </section>

          <section class="flex items-center justify-between border-b border-border-default pb-3">
            <div class="flex items-center gap-2">
              <button data-tab="active" class="rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${D===`active`?`bg-primary text-white`:`bg-bg-card text-text-secondary hover:bg-bg-elevated`}">
                ${d.sessions.tabs.active} (${k.length})
              </button>
              <button data-tab="completed" class="rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${D===`completed`?`bg-primary text-white`:`bg-bg-card text-text-secondary hover:bg-bg-elevated`}">
                ${d.sessions.tabs.completed} (${j.length})
              </button>
            </div>
            <span class="text-xs text-text-muted">
              ${i(d.sessions.heading.registeredCount,{count:M.length})}
            </span>
          </section>

          <section class="grid grid-cols-1 gap-4 md:grid-cols-2">
            ${M.length>0?M.map(e=>A(e)).join(``):`
                  <div class="col-span-full rounded-2xl border border-dashed border-border-default bg-bg-card/50 p-10 text-center">
                    <p class="font-display text-base font-semibold text-text-primary">
                      ${D===`completed`?d.sessions.empty.completedTitle:d.sessions.empty.activeTitle}
                    </p>
                    <p class="mt-1 text-xs text-text-secondary">
                      ${D===`completed`?d.sessions.empty.completedText:d.sessions.empty.activeText}
                    </p>
                  </div>
                `}
          </section>
        </main>

        <footer class="mt-auto flex items-center justify-between border-t border-border-default bg-bg-sidebar px-8 py-3 text-xs text-text-muted">
          <span>${d.sessions.footer.workerReady}</span>
          <span>${d.sessions.footer.localDataNotice}</span>
        </footer>
      </div>
    </div>
  `,E(a),n.querySelector(`#theme-toggle`)?.addEventListener(`click`,S),n.querySelector(`#link-workspace-btn`)?.addEventListener(`click`,async()=>{try{await g(),r(),a()}catch(e){console.warn(`[FS] Directory picker cancelled or unsupported:`,e)}}),n.querySelectorAll(`[data-tab]`).forEach(e=>{e.addEventListener(`click`,()=>{D=e.dataset.tab||`active`,a()})}),n.querySelector(`#new-session-btn`)?.addEventListener(`click`,async()=>{let t=b(),n=_();if(!t||!n)try{t=await g(),n=_(),r()}catch(e){console.warn(`[FS] Directory picker cancelled or unsupported:`,e)}if(!t){alert(`Debes indicar y vincular la carpeta física del workspace antes de comenzar el proceso de desarrollo.`);return}let i=typeof crypto<`u`&&crypto.randomUUID?crypto.randomUUID():Math.random().toString(36).slice(2,10),a=await f({threadId:`session-${i}`,title:`Nueva sesión de desarrollo`,goal:``,skill:`ProjectRigor_Interviewer`,workspaceName:t?.name??`Workspace local`,workspacePath:n});e(a),window.location.hash=`#/sessions/${a}`}),n.querySelectorAll(`[data-reset-session]`).forEach(e=>{e.addEventListener(`click`,async t=>{t.stopPropagation();let n=Number(e.dataset.resetSession);n&&window.confirm(d.common.resetProcessConfirm)&&(await s(n),a())})}),n.querySelectorAll(`[data-delete-session]`).forEach(e=>{e.addEventListener(`click`,async t=>{t.stopPropagation();let n=Number(e.dataset.deleteSession);n&&(c(n),await m(n),a())})}),n.querySelectorAll(`[data-reopen-session]`).forEach(e=>{e.addEventListener(`click`,async t=>{t.stopPropagation();let n=Number(e.dataset.reopenSession);n&&(await y(n,{status:x.IDLE}),window.location.hash=`#/sessions/${n}`)})})}export{j as renderSessionsDashboard,k as updateThinkingPillInDom};