import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowDownToLine, ArrowDownUp, ArrowLeft, ArrowUpRight, Cloud, Clock3, Database,
  Eye, File, FileText, Folder, Image, LogIn, LogOut, Pencil, Search, ShieldCheck,
  Trash2, UploadCloud, X,
} from 'lucide-react';
import { api, canPreview, demoFiles, fileType, formatSize, limit, serverFiles } from './data';
import './styles.css';

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const activityDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const fileFilters = [['All files', 'All'], ['Documents', 'Document'], ['Images', 'Image'], ['Other', 'Other']];
const kindStyle = { Image: ['image', Image], Document: ['document', FileText], Other: ['other', File] };

function FileIcon({ file }) {
  const [style, Icon] = kindStyle[fileType(file)];
  return <span className={'file-icon ' + style}><Icon size={20} /></span>;
}

function IconButton({ icon: Icon, label, onClick, danger = false }) {
  return <button className={'icon-button' + (danger ? ' danger-hover' : '')} type="button" aria-label={label}
    title={label} onClick={onClick}><Icon size={17} /></button>;
}

function Dialog({ title, onClose, children, wide = false }) {
  const panel = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
      previous?.focus();
    };
  }, []);
  return <div className="dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className={'dialog' + (wide ? ' dialog-wide' : '')} tabIndex="-1" ref={panel} role="dialog"
      aria-modal="true" aria-label={title} onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
        if (event.key === 'Tab') {
          const elements = [...panel.current.querySelectorAll('button:not([disabled]), input:not([disabled]), a[href]')];
          if (!elements.length) return;
          const first = elements[0], last = elements.at(-1);
          if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
            event.preventDefault(); last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault(); first.focus();
          }
        }
      }}>
      <header className="dialog-header"><h2>{title}</h2><IconButton icon={X} label="Close dialog" onClick={onClose} /></header>
      {children}
    </section>
  </div>;
}

function Preview({ file, adapter, onClose, onDownload }) {
  const [state, setState] = useState({ loading: true });
  useEffect(() => {
    let cancelled = false, release;
    const controller = new AbortController();
    (async () => {
      if (!canPreview(file)) throw new Error('Preview is available for common image formats, text, CSV, and JSON.');
      const image = fileType(file) === 'Image';
      if (!image && file.size > 262_144) throw new Error('Download this file to view the full text.');
      const link = await adapter.link(file, 'preview');
      if (link.revoke) release = () => URL.revokeObjectURL(link.url);
      if (cancelled) { release?.(); return; }
      if (image) return setState({ image: link.url });
      const response = await fetch(link.url, { signal: controller.signal, referrerPolicy: 'no-referrer' });
      if (!response.ok) throw new Error('Could not load the preview.');
      const text = await response.text();
      if (!cancelled) setState({ text });
    })().catch((error) => { if (!cancelled) setState({ error: error.message }); });
    return () => { cancelled = true; controller.abort(); release?.(); };
  }, [file, adapter]);
  return <Dialog wide title={file.name} onClose={onClose}>
    <div className="preview-body" aria-live="polite">
      {state.loading && <p>Loading preview…</p>}
      {state.error && <p>{state.error}</p>}
      {state.image && <img src={state.image} alt={file.name} referrerPolicy="no-referrer"
        onError={() => setState({ error: 'The image could not be displayed.' })} />}
      {typeof state.text === 'string' && <pre>{state.text}</pre>}
    </div>
    <footer className="dialog-actions"><button className="button primary" onClick={() => onDownload(file)}>
      <ArrowDownToLine size={17} /> Download
    </button></footer>
  </Dialog>;
}

function EditDialog({ state, onClose, onSubmit }) {
  const { file, type } = state;
  const [name, setName] = useState(file.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const renaming = type === 'rename';
  return <Dialog title={renaming ? 'Rename file' : 'Delete file'} onClose={() => !busy && onClose()}>
    <form onSubmit={async (event) => {
      event.preventDefault();
      setBusy(true); setError('');
      try { await onSubmit(name); onClose(); }
      catch (error) { setError(error.message); setBusy(false); }
    }}>
      <div className="form-body">
        {renaming
          ? <label>File name<input value={name} minLength={1} maxLength={160} required onChange={(event) => setName(event.target.value)} /></label>
          : <p>Delete <strong>{file.name}</strong> from this workspace? Its activity record will still be visible.</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <footer className="dialog-actions">
        <button className="button secondary" type="button" onClick={onClose} disabled={busy}>Cancel</button>
        <button className={'button ' + (renaming ? 'primary' : 'destructive')} type="submit" disabled={busy}>
          {busy ? 'Saving…' : renaming ? 'Save name' : 'Delete file'}
        </button>
      </footer>
    </form>
  </Dialog>;
}

function Login({ settings, onSigned, onDemo }) {
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <main className="login-page">
    <div className="brand login-brand"><span className="brand-mark"><Cloud size={23} /></span> Cloud File Manager</div>
    <section className="login-card">
      <h1>{register ? 'Create your workspace' : 'Sign in to your workspace'}</h1>
      <p>Manage files and see their activity in one place.</p>
      <form onSubmit={async (event) => {
        event.preventDefault();
        const body = Object.fromEntries(new FormData(event.currentTarget));
        setError(''); setBusy(true);
        try { onSigned(await api('/auth/' + (register ? 'register' : 'login'), { method: 'POST', body })); }
        catch (error) { setError(error.message); setBusy(false); }
      }}>
        <label>Email<input name="email" type="email" autoComplete="username" required /></label>
        <label>Password<input name="password" type="password" minLength={10} maxLength={128}
          autoComplete={register ? 'new-password' : 'current-password'} required /></label>
        {register && settings.inviteRequired && <label>Invite code<input name="invite" type="password" required /></label>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button primary" disabled={busy}>{busy ? 'Working…' : register ? 'Create account' : 'Sign in'}</button>
      </form>
      <button className="text-button" onClick={() => { setRegister(!register); setError(''); }}>
        {register ? 'Back to sign in' : 'Create an account'}
      </button>
      <button className="text-button" onClick={onDemo}><ArrowUpRight size={15} /> Try the browser demo</button>
    </section>
  </main>;
}

function Workspace({ mode, user, accountMode, onSignOut }) {
  const adapter = mode === 'demo' ? demoFiles : serverFiles;
  const [data, setData] = useState({ files: [], activity: [] });
  const [load, setLoad] = useState(true);
  const [page, setPage] = useState('files');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('All');
  const [sort, setSort] = useState('recent');
  const [notice, setNotice] = useState(null);
  const [upload, setUpload] = useState(null);
  const [drag, setDrag] = useState(false);
  const [preview, setPreview] = useState(null);
  const [edit, setEdit] = useState(null);
  const input = useRef(null);

  const refresh = useCallback(async () => { setData(await adapter.list()); }, [adapter]);
  useEffect(() => {
    refresh().catch((error) => setNotice({ error: true, message: error.message })).finally(() => setLoad(false));
  }, [refresh]);

  const files = data.files.filter((file) => file.name.toLowerCase().includes(search.trim().toLowerCase())
    && (filter === 'All' || fileType(file) === filter))
    .sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : b.createdAt.localeCompare(a.createdAt));
  const size = data.files.reduce((total, file) => total + file.size, 0);
  const modeLabel = mode === 'demo' ? 'Browser demo' : mode === 'cloud' ? 'Private cloud' : 'Local workspace';

  async function sendFiles(selection) {
    if (upload || !selection.length) return;
    setNotice(null);
    const problems = [];
    let success = 0;
    for (const file of selection) {
      if (file.size < 1 || file.size > limit || file.name.length > 160) {
        problems.push(file.name + ': choose a nonempty file up to 25 MB with a shorter name.');
        continue;
      }
      setUpload({ name: file.name, progress: 0 });
      try {
        await adapter.upload(file, (progress) => setUpload({ name: file.name, progress }));
        success++;
      } catch (error) {
        problems.push(file.name + ': ' + error.message);
      }
    }
    setUpload(null);
    await refresh().catch((error) => problems.push(error.message));
    const message = [success ? success + (success === 1 ? ' file uploaded.' : ' files uploaded.') : '', ...problems].filter(Boolean).join(' ');
    setNotice({ error: Boolean(problems.length), message });
    if (success) { setPage('files'); setFilter('All'); setSearch(''); }
  }

  async function download(file) {
    try {
      const link = await adapter.link(file, 'download');
      const element = document.createElement('a');
      element.href = link.url;
      element.download = file.name;
      element.referrerPolicy = 'no-referrer';
      document.body.append(element); element.click(); element.remove();
      if (link.revoke) window.setTimeout(() => URL.revokeObjectURL(link.url), 30_000);
      await refresh();
    } catch (error) {
      setNotice({ error: true, message: error.message });
    }
  }

  return <div className="layout">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark"><Cloud size={22} /></span><span>Cloud File Manager</span></div>
      <nav aria-label="Workspace">
        <span className="nav-title">WORKSPACE</span>
        <button className={page === 'files' ? 'active' : ''} onClick={() => setPage('files')} aria-current={page === 'files' ? 'page' : undefined}>
          <Folder size={19} /> My files
        </button>
        <button className={page === 'activity' ? 'active' : ''} onClick={() => setPage('activity')} aria-current={page === 'activity' ? 'page' : undefined}>
          <Clock3 size={19} /> Activity
        </button>
      </nav>
      <div className="sidebar-footer">
        <div className="mode"><ShieldCheck size={17} /><span>{modeLabel}</span></div>
        {user && <span className="account">{user.email}</span>}
        {(user || accountMode) && <button className="text-button" onClick={async () => {
          try { await onSignOut(); } catch (error) { setNotice({ error: true, message: error.message }); }
        }}>{user ? <LogOut size={17} /> : <LogIn size={17} />}{user ? 'Sign out' : 'Sign in'}</button>}
      </div>
    </aside>
    <main className="main">
      <header className="workspace-header">
        <div><h1>{page === 'files' ? 'My files' : 'Activity'}</h1><p>
          {page === 'files' ? 'Upload, preview, and manage the files in your workspace.' : 'See recent uploads, downloads, renames, and deletions.'}
        </p></div>
        {page === 'files' && <button className="button primary" disabled={!!upload} onClick={() => input.current.click()}>
          <UploadCloud size={19} /> Upload files
        </button>}
      </header>
      <input ref={input} type="file" multiple hidden onChange={(event) => {
        const selection = [...event.target.files]; event.target.value = ''; void sendFiles(selection);
      }} />
      {mode === 'demo' && <div className="demo-notice"><ShieldCheck size={18} /> Demo workspace. Uploaded files stay in this browser.</div>}
      {notice && <div className={'notice' + (notice.error ? ' notice-error' : '')} role={notice.error ? 'alert' : 'status'}>
        <span>{notice.message}</span><IconButton icon={X} label="Dismiss message" onClick={() => setNotice(null)} />
      </div>}
      {page === 'files' ? <>
        <div className="overview">
          <button className={'dropzone' + (drag ? ' dragging' : '')} disabled={!!upload} onClick={() => input.current.click()}
            onDragOver={(event) => { event.preventDefault(); if (!upload) setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(event) => { event.preventDefault(); setDrag(false); void sendFiles([...event.dataTransfer.files]); }}>
            <span className="drop-icon"><UploadCloud size={26} /></span>
            <span><strong>{upload ? upload.name : 'Drag and drop files here'}</strong>
              <small>{upload ? 'Uploading ' + upload.progress + '%' : 'or browse files · Up to 25 MB per file'}</small></span>
          </button>
          <div className="stat"><Folder size={21} /><span><small>Files</small><strong>{data.files.length}</strong></span></div>
          <div className="stat"><Database size={21} /><span><small>Total size</small><strong>{formatSize(size)}</strong></span></div>
        </div>
        {upload && <progress className="upload-progress" max="100" value={upload.progress} aria-label={'Upload progress for ' + upload.name} />}
        <section className="panel" aria-label="File list">
          <div className="toolbar">
            <div className="filters" aria-label="Filter files">
              {fileFilters.map(([label, value]) => <button key={value} aria-pressed={filter === value}
                className={filter === value ? 'selected' : ''} onClick={() => setFilter(value)}>{label}</button>)}
            </div>
            <div className="tools">
              <label className="search"><Search size={17} /><input value={search} onChange={(event) => setSearch(event.target.value)}
                placeholder="Search files" aria-label="Search files" /></label>
              <label className="sort"><ArrowDownUp size={16} /><select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Sort files">
                <option value="recent">Newest</option><option value="name">Name</option>
              </select></label>
            </div>
          </div>
          <div className="table-wrap"><table>
            <thead><tr><th>Name</th><th className="optional">Type</th><th>Size</th><th className="optional">Added</th><th>Actions</th></tr></thead>
            <tbody>{files.map((file) => <tr key={file.id}>
              <td><button className="file-name" onClick={() => setPreview(file)} disabled={file.state === 'deleting'} title={file.name}>
                <FileIcon file={file} /><span>{file.name}</span></button></td>
              <td className="optional">{fileType(file)}</td><td>{formatSize(file.size)}</td>
              <td className="optional">{date.format(new Date(file.createdAt))}</td>
              <td><div className="row-actions">
                {file.state === 'deleting' ? <button className="text-button" onClick={() => setEdit({ type: 'delete', file })}>Retry deletion</button> : <>
                  <IconButton icon={Eye} label={'Preview ' + file.name} onClick={() => setPreview(file)} />
                  <IconButton icon={ArrowDownToLine} label={'Download ' + file.name} onClick={() => download(file)} />
                  <IconButton icon={Pencil} label={'Rename ' + file.name} onClick={() => setEdit({ type: 'rename', file })} />
                  <IconButton icon={Trash2} label={'Delete ' + file.name} danger onClick={() => setEdit({ type: 'delete', file })} />
                </>}
              </div></td>
            </tr>)}</tbody>
          </table></div>
          {!files.length && <div className="empty"><Folder size={28} /><strong>{load ? 'Loading files…' : 'No files to show'}</strong>
            {!load && <p>{search || filter !== 'All' ? 'Try a different search or filter.' : 'Upload a file to get started.'}</p>}</div>}
        </section>
      </> : <section className="panel activity" aria-label="Workspace activity">
        {data.activity.length ? data.activity.map((event) => <div className="activity-row" key={event.id}>
          <span className="event-icon"><Clock3 size={18} /></span>
          <div><strong>{event.name}</strong><small>{event.kind}</small></div>
          <time dateTime={event.at}>{activityDate.format(new Date(event.at))}</time>
        </div>) : <div className="empty"><Clock3 size={28} /><strong>No activity yet</strong></div>}
        <button className="text-button activity-back" onClick={() => setPage('files')}><ArrowLeft size={16} /> Back to files</button>
      </section>}
    </main>
    {preview && <Preview file={preview} adapter={adapter} onClose={() => setPreview(null)} onDownload={download} />}
    {edit && <EditDialog state={edit} onClose={() => setEdit(null)} onSubmit={async (name) => {
      if (edit.type === 'rename') {
        const trimmed = name.trim();
        if (!trimmed || /[<>:"/\\|?*\u0000-\u001f\u007f]/.test(trimmed) || /^\.+$/.test(trimmed)) throw new Error('Enter a valid file name.');
        await adapter.rename(edit.file.id, trimmed);
      } else await adapter.remove(edit.file.id);
      await refresh();
      setNotice({ message: edit.type === 'rename' ? 'File renamed.' : 'File deleted.' });
    }} />}
  </div>;
}

function App() {
  const [settings, setSettings] = useState(null);
  const [user, setUser] = useState(null);
  const [demo, setDemo] = useState(false);
  useEffect(() => {
    (async () => {
      const status = await api('/status');
      if (status.mode !== 'demo') {
        try { setUser(await api('/auth/session')); }
        catch (error) { if (error.status !== 401) throw error; }
      }
      setSettings(status);
    })().catch((error) => setSettings({ error: error.message }));
  }, []);
  if (!settings) return <main className="loading">Opening Cloud File Manager…</main>;
  if (settings.error && !demo) return <main className="loading"><p>{settings.error}</p>
    <button className="button primary" onClick={() => setDemo(true)}>Open browser demo</button></main>;
  if (settings.mode === 'demo' || demo) return <Workspace key="demo" mode="demo" accountMode={!!settings.mode && settings.mode !== 'demo'}
    onSignOut={() => setDemo(false)} />;
  if (!user) return <Login settings={settings} onSigned={setUser} onDemo={() => setDemo(true)} />;
  return <Workspace key={user.email} mode={settings.mode} user={user} onSignOut={async () => {
    await api('/auth/logout', { method: 'POST' });
    setUser(null);
  }} />;
}

createRoot(document.getElementById('root')).render(<App />);
