window.__ModuleLoader__.load({
  id: 'dsh-cooper-session-mailbox',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const {useEffect, useState} = React

    // 原生右栏（@deepseek-ai/dsh-client-ui-sidebar-right）的注册身份。
    // TAB_ID 必须全局唯一，同时是正文注册到侧栏 keyed seat 的 key；
    // TAB_KIND 是 ctx.sidebarRight.openTab(TAB_KIND) 用的名字。
    const TAB_ID = 'dsh-cooper-session-mailbox'
    const TAB_KIND = 'mailbox'
    const ROUTE = '/dsh-cooper-session-mailbox.board'

    const css = {
      // 侧栏的 pane 正文是 height:100% + overflow:hidden 的容器：这里必须自己占满并滚动，
      // 否则超出面板高度的消息会被直接裁掉（看起来像“只显示 4 条”）。
      wrap: {display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13, height: '100%', minHeight: 0, overflow: 'hidden', boxSizing: 'border-box', padding: '10px 12px 12px'},
      // 只有消息列表滚动；头部、对话组、操作栏都固定。
      list: {display: 'flex', flexDirection: 'column', gap: 8, flex: '1 1 auto', minHeight: 0, overflowY: 'auto', paddingRight: 2},
      row: {display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', flexShrink: 0},
      card: {border: '1px solid var(--dsw-alias-border-color,#e3e8ef)', borderRadius: 8, padding: 10, flexShrink: 0},
      muted: {color: 'var(--dsw-alias-text-secondary,#6b7785)', fontSize: 12},
      button: {padding: '4px 9px', border: '1px solid var(--dsw-alias-border-color,#d5dce5)', borderRadius: 6, background: 'transparent', cursor: 'pointer'},
      tab: {padding: '2px 9px', border: '1px solid var(--dsw-alias-border-color,#d5dce5)', borderRadius: 999, background: 'transparent', cursor: 'pointer', fontSize: 12, color: 'inherit'},
      tabActive: {background: 'var(--dsw-alias-fill-secondary,#eef2f7)', borderColor: 'var(--dsw-alias-border-strong,#c9d3de)', fontWeight: 600},
      danger: {padding: '4px 9px', border: '1px solid #c0392b', borderRadius: 6, background: 'transparent', color: '#c0392b', cursor: 'pointer'},
      // 消息列表里每个对话组的分节标题：组名 + 唯一组 id + 条数。
      sectionHead: {display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--dsw-alias-text-secondary,#6b7785)', marginTop: 2, paddingBottom: 3, borderBottom: '1px dashed var(--dsw-alias-border-color,#e3e8ef)', flexShrink: 0},
    }

    // 排序与分组：服务端按时间倒序返回消息，这里只负责「分节」和显示。
    // 分节键是对话组的唯一 id（room-N）：组名唯一且可改名，id 则不会随改名变化，删除后也不复用，
    // 所以历史消息始终跟着 id 走，不会被算到其他组或新建组上。
    const timeOf = value => {
      const ms = Date.parse(value)
      return Number.isFinite(ms) ? ms : 0
    }
    // 本地时间更利于人工核对新旧；原始 ISO 留在 title 里。
    const timeText = value => {
      const ms = Date.parse(value)
      if (!Number.isFinite(ms)) return String(value || '')
      return new Date(ms).toLocaleString('zh-CN', {hour12: false})
    }
    const ALL_GROUPS = '__all__'
    const UNGROUPED = ''

    // 名称输入框同时用于新建组和改名：用户在可见输入框里填写名称后，
    // 点击“名称修改”应直接使用这份草稿，而不是再弹出一个浏览器 prompt。
    // 草稿为空时保留 prompt 作为兼容入口（例如键盘/无输入框的旧宿主）。
    const chooseRenameName = (room, draft, prompt) => {
      if (typeof draft === 'string' && draft.trim()) return draft
      return prompt(`把对话组「${room.name}」改名为：`, room.name)
    }

    /**
     * 把消息按对话组 id 分节。
     * @param {Array<any>} messages 服务端返回的消息，已按 createdAt 倒序
     * @param {Array<{id: string, name: string}>} rooms 当前存活的对话组
     * @param {Array<{id: string, name: string}>} archivedRooms 有完整归档记录的已删除组
     * @returns {Array<{id: string, name: string|null, live: boolean, archived: boolean, count: number, latest: number, messages: Array<any>}>}
     */
    function sectionsOf(messages, rooms, archivedRooms = []) {
      const grouped = new Map()
      for (const message of messages) {
        const id = message.room || ''
        if (!grouped.has(id)) grouped.set(id, [])
        grouped.get(id).push(message)
      }
      const sections = [...grouped].map(([id, list]) => {
        const room = id ? rooms.find(candidate => candidate.id === id) : null
        const archived = id ? archivedRooms.find(candidate => candidate.id === id) : null
        const fallbackName = list[0] && typeof list[0].roomName === 'string' ? list[0].roomName : null
        return {
          id,
          // 空 id 是历史未归组；有 id 但找不到记录时由界面显示「已删除的对话组（id）」。
          name: id ? (room ? room.name : (archived ? archived.name : fallbackName)) : '历史未归组',
          live: Boolean(room),
          archived: Boolean(archived) && !room,
          count: list.length,
          latest: timeOf(list[0] && list[0].createdAt),
          messages: list,
        }
      })
      // 最新有消息的组排在最上面，这样「新数据在上」在节与节之间也成立。
      return sections.sort((a, b) => (b.latest - a.latest) || (a.id < b.id ? -1 : 1))
    }

    // 具体组只看本组消息；全部组是显式总览；未分组没有可发送或可展示的组消息。
    function messagesOf(messages, tab, showDeleted) {
      const filtered = messages.filter(m => Boolean(m.delete) === showDeleted)
      if (tab === ALL_GROUPS) return filtered
      if (tab === UNGROUPED) return []
      return filtered.filter(m => m.room === tab)
    }

    // 会话成员区域同样按查看范围过滤：具体组看成员，未分组看零归属会话，全部组看所有会话。
    function sessionsOf(sessions, tab) {
      const idsOf = session => Array.isArray(session.roomIds) ? session.roomIds : []
      if (tab === ALL_GROUPS) return sessions
      if (tab === UNGROUPED) return sessions.filter(session => idsOf(session).length === 0)
      return sessions.filter(session => idsOf(session).includes(tab))
    }

    function Board() {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [showDeleted, setShowDeleted] = useState(false)
      // 'default' 是明确的默认单组视图；'__all__' 是显式跨组总览；'' 是未分组筛选。
      const [tab, setTab] = useState('default')
      const [newGroupName, setNewGroupName] = useState('')
      // 轮次上限编辑中的草稿；null 表示跟随服务端值。
      const [roundDraft, setRoundDraft] = useState(null)

      const load = () => fetch(ROUTE, {cache: 'no-store'})
        .then(r => r.json())
        .then(j => { if (j.ok) { setData(j); setError('') } else setError(j.error || '读取失败') })
        .catch(e => setError(String(e.message || e)))

      const act = (body, confirmText) => {
        if (confirmText && !window.confirm(confirmText)) return Promise.resolve(null)
        return fetch(ROUTE, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})
          .then(r => r.json())
          .then(j => {
            if (j.ok !== false) {
              setData(j)
              setError('')
            } else {
              setError(j.error || '操作失败')
            }
            return j
          })
          .catch(e => { setError(String(e.message || e)); return null })
      }

      const remove = (id) => act({action: 'delete', id}, '确定逻辑删除这条消息吗？之后可以恢复。')
      const restore = (id) => act({action: 'restore', id})
      const removeAll = () => act({action: 'deleteAll'}, '确定逻辑删除全部消息吗？消息不会物理删除，可以在“已删除”视图中恢复。')
      const restoreAll = () => act({action: 'restoreAll'}, '确定恢复全部已删除消息吗？')
      const purge = (id) => act({action: 'purge', id}, '确定彻底删除这条消息吗？此操作不可恢复。')
      const purgeAll = () => act({action: 'purgeAll'}, '确定彻底删除全部已删除消息吗？此操作不可恢复。')

      useEffect(() => {
        load()
        const timer = setInterval(load, 5000)
        return () => clearInterval(timer)
      }, [])

      const counts = (data && data.counts) || {}
      const messages = data ? data.messages.filter(m => Boolean(m.delete) === showDeleted) : []
      const sessions = (data && data.sessions) || []
      const rooms = (data && data.rooms) || []
      const archivedRooms = (data && data.archivedRooms) || []
      const settings = (data && data.settings) || {maxRounds: 12}
      // 轮次上限：失焦或回车时提交，避免输入过程中每一击都发请求。
      const commitRounds = () => {
        if (roundDraft === null) return
        const value = Number(roundDraft)
        setRoundDraft(null)
        if (!Number.isFinite(value) || value < 1 || value > 1000) return
        if (value === settings.maxRounds) return
        act({action: 'setMaxRounds', value})
      }

      const idsOf = session => Array.isArray(session.roomIds) ? session.roomIds : []
      // 已选组被其他窗口删除时自动回到默认组；不把「全部组」或「未分组」当成组。
      const tabIsKnown = tab === ALL_GROUPS || tab === UNGROUPED || rooms.some(room => room.id === tab)
      const activeTab = tabIsKnown ? tab : 'default'
      const activeRoom = rooms.find(room => room.id === activeTab) || null
      const visibleSessions = sessionsOf(sessions, activeTab)
      const shownMessages = messagesOf(messages, activeTab, showDeleted)
      const sections = sectionsOf(shownMessages, rooms, archivedRooms)
      const tabs = [
        {id: ALL_GROUPS, label: '全部组'},
        ...rooms.map(room => ({id: room.id, label: room.name})),
        {id: UNGROUPED, label: '未分组'},
      ]
      const countOf = id => {
        if (id === ALL_GROUPS) return sessions.length
        if (id === UNGROUPED) return sessions.filter(session => idsOf(session).length === 0).length
        return sessions.filter(session => idsOf(session).includes(id)).length
      }
      const groupIssues = [...rooms, ...archivedRooms].filter(room => room.docIssue)
      const memberCount = sessions.filter(session => idsOf(session).length > 0).length

      const toggleMember = (id, roomId, add) => act({action: add ? 'addMember' : 'removeMember', id, roomId})
      const leaveAllFor = session => {
        if (!window.confirm(`把「${session.name || session.id}」移出全部对话组？它会变成未分组，直到重新加入某个组。`)) return
        act({action: 'leaveAll', id: session.id})
      }

      const createGroup = async () => {
        const known = new Set(rooms.map(room => room.id))
        const res = await act({action: 'createRoom', name: newGroupName})
        if (res && res.ok !== false) {
          setNewGroupName('')
          // 新建后切到新组；仍然从返回的看板数据里按 id 差集找，不猜自动编号。
          const created = ((res && res.rooms) || []).find(room => !known.has(room.id))
          if (created) setTab(created.id)
        }
      }
      const renameGroup = async room => {
        const name = chooseRenameName(room, newGroupName, window.prompt)
        if (name === null) return
        const res = await act({action: 'renameRoom', id: room.id, name})
        if (res && res.ok !== false) setNewGroupName('')
      }
      const removeRoom = async room => {
        if (room.id === 'default') return
        const ok = window.confirm(`删除「${room.name}」？组内会话只会失去这个组，仍留在其他组；该组的历史消息与文档目录会保留；组名和文档目录归档后不能再给新组使用。`)
        if (!ok) return
        const res = await act({action: 'deleteRoom', id: room.id})
        if (res && res.ok !== false && activeTab === room.id) setTab('default')
      }

      const emptyMessages = activeTab === ALL_GROUPS
        ? (showDeleted ? '暂无已删除消息' : '暂无消息')
        : activeTab === UNGROUPED
          ? '「未分组」没有组消息；历史未归组消息请在「全部组」总览中查看。'
          : (showDeleted ? '这个对话组还没有已删除消息' : '这个对话组还没有消息')

      return h('div', {style: css.wrap},
        h('div', {style: css.row},
          h('strong', null, 'Session mailbox'),
          h('span', {style: css.muted}, '当前 Host 的消息看板')),
        h('div', {style: css.row},
          h('span', {style: css.muted}, `收件 ${counts.inbox || 0}`),
          h('span', {style: css.muted}, `已完成 ${counts.done || 0}`),
          h('span', {style: css.muted}, `过期 ${counts.expired || 0}`),
          h('span', {style: css.muted}, `未送达 ${counts.undeliverable || 0}`),
          h('span', {style: {flex: 1}}),
          h('span', {style: css.muted}, '轮次上限'),
          h('input', {
            type: 'number', min: 1, max: 1000,
            value: roundDraft ?? settings.maxRounds,
            title: '连续自动往返的最大轮数（1–1000）',
            style: {width: 62, fontSize: 12, padding: '2px 4px'},
            onChange: e => setRoundDraft(e.target.value),
            onBlur: commitRounds,
            onKeyDown: e => { if (e.key === 'Enter') e.currentTarget.blur() },
          }),
          h('span', {style: css.muted}, '轮')),
        h('div', {style: {...css.card, maxHeight: '45%', overflowY: 'auto'}},
          h('div', {style: css.row},
            h('strong', null, '对话组'),
            h('span', {style: css.muted}, `${rooms.length} 组 · ${memberCount}/${sessions.length} 个会话有组归属`)),
          h('div', {style: {display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 8}},
            tabs.map(t => {
              const count = countOf(t.id)
              const label = t.label
              const isAll = t.id === ALL_GROUPS
              const isUngroupedTab = t.id === UNGROUPED
              return h('button', {
                key: t.id === '' ? '__ungrouped__' : t.id,
                type: 'button',
                title: `${label}${!isAll && !isUngroupedTab ? ` · ${t.id}` : ''}：${count} 个会话`,
                onClick: () => setTab(t.id),
                style: {...css.tab, ...(activeTab === t.id ? css.tabActive : null)},
              },
                label,
                // 组名现在是唯一名称，页签仍显示稳定的组 id，便于和归档 / 历史记录核对。
                !isAll && !isUngroupedTab ? h('span', {style: {marginLeft: 5, fontSize: 10, opacity: 0.7}}, t.id) : null,
                h('span', {style: {marginLeft: 5, fontSize: 11, opacity: 0.75}}, `(${count})`))
            })),
          h('div', {style: {...css.row, marginTop: 6}},
            h('input', {
              type: 'text', value: newGroupName,
              placeholder: '新组名称（新建或改名）', 'aria-label': '新组名称（新建或改名）',
              maxLength: 40,
              style: {flex: 1, minWidth: 120, fontSize: 12, padding: '2px 6px'},
              onChange: e => setNewGroupName(e.target.value),
            }),
            h('button', {type: 'button', style: css.button, onClick: createGroup}, '新建组')),
          activeRoom
            ? h('div', {style: {...css.row, marginTop: 6}},
              h('span', {style: css.muted}, `当前查看：${activeRoom.name} · ${activeRoom.id}`),
              h('span', {style: {flex: 1}}),
              activeRoom.id !== 'default'
                ? h('button', {type: 'button', style: css.button, onClick: () => renameGroup(activeRoom)}, '名称修改')
                : null,
              activeRoom.id !== 'default'
                ? h('button', {type: 'button', style: css.danger, onClick: () => removeRoom(activeRoom)}, '删除本组')
                : null)
            : h('div', {style: {...css.muted, marginTop: 6}},
              activeTab === ALL_GROUPS ? '当前查看：全部组（跨组总览）' : '当前查看：未分组'),
          activeRoom && activeRoom.docDir
            ? h('div', {style: {...css.muted, marginTop: 4}}, `文档目录：${activeRoom.docDir}`)
            : null,
          groupIssues.length
            ? h('div', {style: {marginTop: 6}},
              groupIssues.map(room => h('div', {key: `issue:${room.id}`, style: {fontSize: 12, color: '#b45309'}},
                `组「${room.name || room.id}」：${(room.docIssue && room.docIssue.message) || '请先改名后启用文档目录。'}${room.deletedAt ? '（已归档）' : ''}`)))
            : null,
          visibleSessions.length === 0
            ? h('div', {style: {...css.muted, marginTop: 6}},
              activeTab === UNGROUPED
                ? '没有未分组的会话'
                : activeTab === ALL_GROUPS
                  ? '还没有会话'
                  : '这个组里还没有会话；切到「全部组」或「未分组」勾选归属即可加入')
            : visibleSessions.map(session => {
              const memberOf = idsOf(session)
              return h('div', {key: session.id, style: {marginTop: 8, paddingTop: 6, borderTop: '1px solid var(--dsw-alias-border-color,#eef2f7)'}},
                h('div', {style: {display: 'flex', gap: 8, alignItems: 'center'}},
                  h('span', {style: {flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}, title: session.id},
                    session.name === session.id ? `未命名会话 · ${session.id.slice(-6)}` : session.name),
                  h('span', {style: css.muted}, memberOf.length ? `属于 ${memberOf.length} 组` : '未分组'),
                  h('button', {
                    type: 'button', style: css.button, title: '将本会话移出所有对话组',
                    onClick: () => leaveAllFor(session),
                  }, '移出全部组')),
                h('div', {style: {display: 'flex', flexWrap: 'wrap', gap: '2px 10px', marginTop: 4, paddingLeft: 2}},
                  rooms.map(room => h('label', {
                    key: room.id,
                    title: `${room.name} · ${room.id}`,
                    style: {display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 12, cursor: 'pointer'},
                  },
                    h('input', {
                      type: 'checkbox',
                      checked: memberOf.includes(room.id),
                      onChange: e => toggleMember(session.id, room.id, e.target.checked),
                    }),
                    room.name)))
              )
            })),
        // 操作栏固定在「对话组」下方、消息列表上方，不随消息滚动。选中具体组本身就只看该组。
        h('div', {style: {...css.row, paddingBottom: 6, borderBottom: '1px solid var(--dsw-alias-border-color,#e3e8ef)'}},
          h('span', {style: {flex: 1}}),
          h('button', {style: css.button, onClick: () => setShowDeleted(!showDeleted)}, showDeleted ? '查看正常消息' : '查看已删除'),
          h('button', {style: css.button, onClick: showDeleted ? restoreAll : removeAll}, showDeleted ? '全部恢复' : '全部删除'),
          showDeleted ? h('button', {style: css.danger, onClick: purgeAll}, '彻底删除') : null,
          h('button', {style: css.button, onClick: load}, '刷新')),
        error ? h('div', {style: {...css.card, color: '#c0392b'}}, error) : null,
        // 只有消息列表滚动；头部、对话组、操作栏都固定。
        h('div', {style: css.list},
          !data ? h('div', {style: css.muted}, '读取中…') : null,
          data && shownMessages.length === 0
            ? h('div', {style: {...css.card, ...css.muted}}, emptyMessages)
            : null,
          // 消息按对话组 id 分节，节内、节与节之间都是「新数据在上」。
          sections.flatMap(section => [
            h('div', {key: `group:${section.id || '__none__'}`, style: css.sectionHead},
              h('strong', {style: {color: 'inherit'}},
                section.name || (section.id ? `已删除的对话组（${section.id}）` : '历史未归组')),
              section.id && section.name ? h('span', {style: {fontSize: 10, opacity: 0.7}}, section.id) : null,
              !section.live && section.id && section.archived ? h('span', {style: {fontSize: 10, color: '#c0392b'}}, '组已删除') : null,
              h('span', {style: {flex: 1}}),
              h('span', null, `${section.count} 条`)),
            ...section.messages.map(m => h('div', {key: m.id, style: css.card},
              h('div', {style: css.row},
                h('strong', null, m.kind || m.type),
                h('span', {style: css.muted}, m.status),
                h('span', {style: {flex: 1}}),
                h('span', {style: css.muted}, m.box)),
              h('div', {style: {marginTop: 5}}, m.summary),
              h('div', {style: {...css.muted, marginTop: 5}, title: m.createdAt}, `${m.from} → ${m.to} · ${timeText(m.createdAt)}`),
              h('div', {style: {display: 'flex', gap: 6, marginTop: 6}},
                showDeleted
                  ? h('button', {style: css.button, onClick: () => restore(m.id)}, '恢复')
                  : h('button', {style: css.button, onClick: () => remove(m.id)}, '删除'),
                showDeleted ? h('button', {style: css.danger, onClick: () => purge(m.id)}, '彻底删除') : null))),
          ])))
    }

    // 指南页卡片图标。宿主 tab 定义没有图标字段，卡片图标只由 guide[].icon 提供。
    function MailboxIcon(props) {
      const size = (props && props.size) || 20
      return h('svg', {width: size, height: size, viewBox: '0 0 36 36', fill: 'none', 'aria-hidden': true},
        h('path', {
          d: 'M9 10.5h18a2 2 0 0 1 2 2V23a2 2 0 0 1-2 2H15l-4.5 3.5V25H9a2 2 0 0 1-2-2V12.5a2 2 0 0 1 2-2Z',
          fill: 'currentColor', opacity: 0.85,
        }),
        h('path', {
          d: 'm8.8 12.7 7.8 6.2a2.2 2.2 0 0 0 2.8 0l7.8-6.2',
          stroke: 'var(--dsw-alias-bg-base,#fff)', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        }))
    }

    // 阶段一：静态类型声明。id 全局唯一，kind 属于 extension band（页面类型不声明 patterns）。
    function tabDefinition() {
      return {
        id: TAB_ID,
        kind: TAB_KIND,
        priority: 'extension',
        title: () => 'Mailbox',
        guide: [{
          id: 'board',
          order: 60,
          title: () => 'Mailbox 看板',
          description: () => '本机 Session 之间的消息、回执与归档',
          icon: MailboxIcon,
        }],
      }
    }

    // 阶段二：正文注册到 keyed seat，key 必须等于 definition.id。
    // 只在宿主提供 sidebarRightTabs 时执行，旧宿主（无原生侧栏）自动跳过。
    function registerNativeSidebar(ctx) {
      const tabs = ctx.sidebarRightTabs
      const slots = ctx.slots
      if (!tabs || typeof tabs.register !== 'function' || !slots) return

      ctx.effect(() => {
        try {
          const dispose = tabs.register(tabDefinition())
          console.info('[dsh-cooper-session-mailbox] 原生右栏 tab 类型已注册：kind=mailbox')
          return dispose
        } catch (error) {
          console.warn('[dsh-cooper-session-mailbox] 原生右栏 tab 类型注册失败：', (error && error.message) || error)
          return () => {}
        }
      }, 'dsh-cooper-session-mailbox: native tab type')

      ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register(
        {name: 'sidebar.right.pane.tab', key: TAB_ID},
        Board,
      )), 'dsh-cooper-session-mailbox: native tab body')
    }

    const api = {
      inject: ['slots'],
      apply(ctx) {
        const slots = ctx.slots || (typeof ctx.get === 'function' ? ctx.get('slots') : undefined)
        // 设置页里的只读看板：保留原有入口，位置和行为不变。
        if (slots) ctx.effect(() => slots.inject('settings.section', () => slots.register(
          {name: 'settings.section', id: 'dsh-cooper-session-mailbox', order: 72, label: 'Mailbox 看板'},
          () => h(Board),
        )), 'dsh-cooper-session-mailbox: settings section')
        // 原生右侧栏：宿主有 sidebarRightTabs 才注册；不依赖 dsh-better-sidebar。
        if (typeof ctx.inject === 'function') ctx.inject(['sidebarRightTabs'], (scope) => registerNativeSidebar(scope))
      },
    }
    // 纯函数只在 node --test（没有 DOM）里挂出去，宿主浏览器侧不多暴露任何字段。
    if (typeof document === 'undefined') api.testables = {sectionsOf, messagesOf, sessionsOf, timeText, timeOf, chooseRenameName}
    return api
  },
})
