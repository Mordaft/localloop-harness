import{g as e,h as t,y as n}from"./index-RN7odusm.js";import{_t as r,ft as i,lt as a,pt as o}from"./core-mcp-llm-CI8rgql5.js";import{i as s,n as c,o as l,t as u}from"./shared-CyVNhzq6.js";var d=``;async function f(f,p){let m=e(),h=await r().catch(()=>i()),g=o(),_=a(),v=[],y=d.trim().toLowerCase();if(y){try{v=await h.search({query:d,limit:60})}catch{v=[]}if(v.length===0)try{v=(await g.listHeaders()).filter(e=>e.title.toLowerCase().includes(y)||e.type.toLowerCase().includes(y)||e.project.toLowerCase().includes(y)||e.tags.some(e=>e.toLowerCase().includes(y))).slice(0,60).map(e=>({header:e,score:1}))}catch{}}else try{v=(await g.listHeaders()).slice(0,60).map(e=>({header:e,score:0}))}catch{v=await h.search({query:``,limit:60}).catch(()=>[])}let b=await _.listAllSummaries().catch(()=>[]);f.innerHTML=`
    <div class="flex min-h-screen bg-bg-app text-text-primary">
      ${s(`memory`)}

      <div class="flex flex-1 flex-col">
        <header class="flex items-center justify-between border-b border-border-default bg-bg-app/85 px-8 py-5 backdrop-blur">
          <div>
            <p class="text-xs uppercase tracking-[0.2em] text-primary">${m.memory.eyebrow}</p>
            <h1 class="font-display text-2xl font-bold text-text-primary">${m.memory.title}</h1>
          </div>
          <div class="flex items-center gap-2.5">
            ${c()}
            <button id="theme-toggle" class="rounded-lg border border-border-default bg-bg-card p-2 text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary" title="${m.common.toggleTheme}">
              ${n(`sun-moon`,`h-4 w-4`)}
            </button>
          </div>
        </header>

        <main class="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-8 py-7">
          <p class="text-sm text-text-secondary">${m.memory.subtitle}</p>

          <!-- Search Bar -->
          <div class="relative">
            <div class="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 text-text-muted">
              ${n(`magnifying-glass`,`h-4 w-4`)}
            </div>
            <input
              id="memory-search-input"
              type="search"
              value="${d.replace(/"/g,`&quot;`)}"
              placeholder="${m.memory.searchPlaceholder}"
              class="w-full rounded-xl border border-border-default bg-bg-card py-2.5 pl-10 pr-4 text-sm text-text-primary outline-none transition focus:border-primary"
            />
          </div>

          <!-- Engram Memories Table -->
          <section class="rounded-2xl border border-border-default bg-bg-card p-6">
            <div class="mb-4 flex items-center justify-between">
              <div>
                <h2 class="font-display text-base font-bold text-text-primary">${m.memory.engramsTitle}</h2>
                <p class="text-xs text-text-muted">${m.memory.engramsSubtitle}</p>
              </div>
              <div class="flex items-center gap-2">
                <button
                  id="refresh-memory-btn"
                  class="flex items-center gap-1 rounded-lg border border-border-default bg-bg-app px-2.5 py-1 text-xs text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary"
                  title="Sincronizar con IndexedDB"
                >
                  ${n(`arrow-path`,`h-3.5 w-3.5`)}
                  <span>Sincronizar</span>
                </button>
                <span class="rounded-lg bg-primary/15 px-2.5 py-1 font-mono text-xs font-semibold text-primary">
                  ${v.length}
                </span>
              </div>
            </div>

            ${v.length>0?`
                  <div class="overflow-x-auto">
                    <table class="w-full text-left text-xs">
                      <thead class="border-b border-border-default text-text-muted">
                        <tr>
                          <th class="pb-2.5 font-semibold">${m.memory.colTitle}</th>
                          <th class="pb-2.5 font-semibold">${m.memory.colType}</th>
                          <th class="pb-2.5 font-semibold">${m.memory.colProject}</th>
                          <th class="pb-2.5 font-semibold">${m.memory.colTags}</th>
                          <th class="pb-2.5 font-semibold">${m.memory.colRecords}</th>
                          <th class="pb-2.5 font-semibold">${m.memory.colUpdated}</th>
                        </tr>
                      </thead>
                      <tbody class="divide-y divide-border-subtle">
                        ${v.map(e=>`
                            <tr class="hover:bg-bg-elevated/40">
                              <td class="py-3 pr-3 font-medium text-text-primary">${e.header.title}</td>
                              <td class="py-3 pr-3">
                                <span class="rounded bg-accent/15 px-2 py-0.5 font-mono text-[10px] text-accent">${e.header.type}</span>
                              </td>
                              <td class="py-3 pr-3 font-mono text-[11px] text-text-secondary">${e.header.project}</td>
                              <td class="py-3 pr-3">
                                <div class="flex flex-wrap gap-1">
                                  ${e.header.tags.slice(0,4).map(e=>`<span class="rounded border border-border-default bg-bg-app px-1.5 py-0.5 font-mono text-[10px] text-text-muted">${e}</span>`).join(``)}
                                </div>
                              </td>
                              <td class="py-3 pr-3 font-mono text-text-secondary">${e.header.recordCount}</td>
                              <td class="py-3 font-mono text-[11px] text-text-muted">${t(e.header.updatedAt)}</td>
                            </tr>
                          `).join(``)}
                      </tbody>
                    </table>
                  </div>
                `:`<p class="rounded-xl border border-dashed border-border-default p-8 text-center text-xs text-text-muted">${m.memory.emptyEngrams}</p>`}
          </section>

          <!-- LangGraph Checkpoints Table -->
          <section class="rounded-2xl border border-border-default bg-bg-card p-6">
            <div class="mb-4 flex items-center justify-between">
              <div>
                <h2 class="font-display text-base font-bold text-text-primary">${m.memory.checkpointsTitle}</h2>
                <p class="text-xs text-text-muted">${m.memory.checkpointsSubtitle}</p>
              </div>
              <span class="rounded-lg bg-accent/15 px-2.5 py-1 font-mono text-xs font-semibold text-accent">
                ${b.length}
              </span>
            </div>

            ${b.length>0?`
                  <div class="overflow-x-auto">
                    <table class="w-full text-left text-xs">
                      <thead class="border-b border-border-default text-text-muted">
                        <tr>
                          <th class="pb-2.5 font-semibold">Thread ID</th>
                          <th class="pb-2.5 font-semibold">Checkpoint ID</th>
                          <th class="pb-2.5 font-semibold">Parent ID</th>
                          <th class="pb-2.5 font-semibold">${m.memory.colUpdated}</th>
                        </tr>
                      </thead>
                      <tbody class="divide-y divide-border-subtle font-mono text-[11px]">
                        ${b.slice(0,30).map(e=>`
                            <tr class="hover:bg-bg-elevated/40">
                              <td class="py-2.5 pr-3 text-primary">${e.threadId}</td>
                              <td class="py-2.5 pr-3 text-text-secondary">${e.checkpointId}</td>
                              <td class="py-2.5 pr-3 text-text-muted">${e.parentCheckpointId||`—`}</td>
                              <td class="py-2.5 text-text-muted">${t(e.createdAt)}</td>
                            </tr>
                          `).join(``)}
                      </tbody>
                    </table>
                  </div>
                `:`<p class="rounded-xl border border-dashed border-border-default p-8 text-center text-xs text-text-muted">${m.memory.emptyCheckpoints}</p>`}
          </section>
        </main>
      </div>
    </div>
  `,u(p),f.querySelector(`#theme-toggle`)?.addEventListener(`click`,l),f.querySelector(`#refresh-memory-btn`)?.addEventListener(`click`,()=>{p()});let x=f.querySelector(`#memory-search-input`);x?.addEventListener(`change`,()=>{d=x.value.trim(),p()}),x?.addEventListener(`search`,()=>{d=x.value.trim(),p()}),x?.addEventListener(`keydown`,e=>{e.key===`Enter`&&(d=x.value.trim(),p())})}export{f as renderMemoryExplorer};