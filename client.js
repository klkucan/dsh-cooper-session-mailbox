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
    }

    function Board() {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [showDeleted, setShowDeleted] = useState(false)
      // 当前选中的对话组页签（'' = 未分组）。
      const [tab, setTab] = useState('default')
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
          .then(j => { if (j.ok !== false) load(); else setError(j.error || '操作失败'); return j })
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
      // 对话组：按组切页，当前页只显示本组会话；「未分组」是独立页签。
      const roomIds = new Set(rooms.map(r => r.id))
      const tabOf = s => s.room || ''
      const activeTab = tab === '' ? '' : (roomIds.has(tab) ? tab : 'default')
      const activeRoom = activeTab ? rooms.find(r => r.id === activeTab) : null
      const visible = sessions.filter(s => tabOf(s) === activeTab)
      const tabs = [...rooms.map(r => ({id: r.id, label: r.name})), {id: '', label: '未分组'}]
      const countOf = id => sessions.filter(s => tabOf(s) === id).length
      const assign = (id, roomId) => act({action: 'assign', id, roomId: roomId || null})
      // 新建后自动切到新组：返回体里 diff 出新增的房间，不需要再猜编号。
      const newRoom = async body => {
        const known = new Set(rooms.map(r => r.id))
        const res = await act(body)
        const created = ((res && res.rooms) || []).find(r => !known.has(r.id))
        if (created) setTab(created.id)
        return created
      }
      const createRoomFor = id => newRoom({action: 'createRoom', assign: id})
      const addRoom = () => newRoom({action: 'createRoom'})
      const removeRoom = async room => {
        const count = (room.members || []).length
        if (count > 0 && !window.confirm(`删除「${room.name}」？组内 ${count} 个会话会变成「未分组」。`)) return
        await act({action: 'deleteRoom', id: room.id})
        if (activeTab === room.id) setTab('default')
      }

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
            h('span', {style: css.muted}, `${rooms.length} 组 · ${sessions.filter(s => s.room).length}/${sessions.length} 在线`)),
          h('div', {style: {display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 8}},
            tabs.map(t => {
              const count = countOf(t.id)
              return h('button', {
                key: t.id || '__none__',
                type: 'button',
                title: `${t.label}：${count} 个会话`,
                onClick: () => setTab(t.id),
                style: {...css.tab, ...(activeTab === t.id ? css.tabActive : null)},
              },
                t.label,
                // 人数用括号区分，避免「对话组 1 2」这种“到底哪个是名字”的歧义。
                h('span', {style: {marginLeft: 5, fontSize: 11, opacity: 0.75}}, `(${count})`))
            }),
            h('button', {type: 'button', title: '新建对话组', onClick: addRoom, style: {...css.tab, borderStyle: 'dashed'}}, '＋')),
          activeRoom && activeRoom.id !== 'default'
            ? h('div', {style: {...css.row, marginTop: 6}},
              h('span', {style: css.muted}, `当前组：${activeRoom.name}`),
              h('span', {style: {flex: 1}}),
              h('button', {style: {...css.button, color: '#c0392b', borderColor: '#c0392b'}, onClick: () => removeRoom(activeRoom)}, '删除本组'))
            : null,
          visible.length === 0
            ? h('div', {style: {...css.muted, marginTop: 6}}, activeTab === ''
              ? '没有未分组的会话'
              : '这个组里还没有会话，切到「未分组」把会话移进来')
            : null,
          visible.map(s => h('div', {key: s.id, style: {display: 'flex', gap: 8, alignItems: 'center', marginTop: 6}},
            h('span', {style: {flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}, title: s.id},
              s.name === s.id ? `未命名会话 · ${s.id.slice(-6)}` : s.name),
            h('select', {
              value: s.room || '',
              title: s.id,
              style: {maxWidth: 150, fontSize: 12, padding: '2px 4px'},
              onChange: e => { const value = e.target.value; if (value === '__new__') createRoomFor(s.id); else assign(s.id, value) },
            },
              h('option', {value: ''}, '未分组'),
              rooms.map(r => h('option', {key: r.id, value: r.id}, r.name)),
              h('option', {value: '__new__'}, '＋ 新建组'))))),
        // 操作栏固定在「对话组」下方、消息列表上方，不随消息滚动。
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
          data && messages.length === 0
            ? h('div', {style: {...css.card, ...css.muted}}, showDeleted ? '暂无已删除消息' : '暂无消息')
            : null,
          messages.map(m => h('div', {key: m.id, style: css.card},
            h('div', {style: css.row},
              h('strong', null, m.kind || m.type),
              h('span', {style: css.muted}, m.status),
              h('span', {style: {flex: 1}}),
              h('span', {style: css.muted}, m.box)),
            h('div', {style: {marginTop: 5}}, m.summary),
            h('div', {style: {...css.muted, marginTop: 5}}, `${m.from} → ${m.to} · ${m.createdAt}`),
            h('div', {style: {display: 'flex', gap: 6, marginTop: 6}},
              showDeleted
                ? h('button', {style: css.button, onClick: () => restore(m.id)}, '恢复')
                : h('button', {style: css.button, onClick: () => remove(m.id)}, '删除'),
              showDeleted ? h('button', {style: css.danger, onClick: () => purge(m.id)}, '彻底删除') : null)))))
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

    return {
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
  },
})