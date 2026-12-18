import { useEffect, useRef, useState } from 'react';
import { Download, FolderOpen, Loader2, Monitor, Moon, RefreshCw, Sun, Upload } from 'lucide-react';
import { api, MOCK } from '../api/client';
import { useImport, useMeta, useTheme, useToast } from '../lib/app';
import { useAsync } from '../lib/useAsync';
import { ago, bytes, date, int } from '../lib/format';
import type { ImportResult, ThemeSetting } from '../api/types';
import { Card, Empty, ErrorBox, PageHead, Segmented, SkeletonRows } from '../components/ui';

export default function Settings() {
  const { theme, setTheme } = useTheme();
  const { meta, revision, bump } = useMeta();
  const toast = useToast();
  const settings = useAsync(() => api.settings(), [revision]);
  const saves = useAsync(() => api.saves(), [revision]);
  const imp = useImport();
  const [gameDir, setGameDir] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [lastResult, setLastResult] = useState<ImportResult>();
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (settings.data) setGameDir(settings.data.game_dir ?? '');
  }, [settings.data]);

  const saveDir = async () => {
    try {
      await api.updateSettings({ game_dir: gameDir });
      toast('success', 'Game folder saved');
      settings.reload();
    } catch (e) {
      toast('error', 'Could not save game folder', (e as Error).message);
    }
  };

  const extract = async () => {
    setExtracting(true);
    try {
      const r = await api.extract(gameDir || undefined);
      toast('success', 'Game data re-extracted', `${r.files?.length ?? 0} files, ${int(r.icons)} icons${r.game_version ? ` · version ${r.game_version}` : ''}`);
      bump();
    } catch (e) {
      toast('error', 'Extraction failed', (e as Error).message);
    } finally {
      setExtracting(false);
    }
  };

  const doImport = async (path?: string, f?: File) => {
    const r = await imp.run(path, f);
    if (r) {
      setLastResult(r);
      saves.reload();
    }
  };

  return (
    <div className="page">
      <PageHead title="Settings" sub={meta?.app} />
      <div className="grid grid-2">
        <Card title="Appearance">
          <div className="field">
            <span className="label">Theme</span>
            <Segmented<ThemeSetting>
              value={theme}
              onChange={setTheme}
              ariaLabel="Theme"
              options={[
                { value: 'system', label: <><Monitor size={14} /> System</> },
                { value: 'light', label: <><Sun size={14} /> Light</> },
                { value: 'dark', label: <><Moon size={14} /> Dark</> },
              ]}
            />
            <span className="faint small">Saved on the server and applied instantly. System follows your OS setting.</span>
          </div>
        </Card>

        <Card title="Game data" sub={meta?.game_data ? `extracted ${ago(meta.game_data.extracted_at)}` : 'not extracted'}>
          <div className="col gap-12">
            <div className="field">
              <label className="label" htmlFor="gamedir">Melvor Idle 2 install folder</label>
              <div className="row">
                <div className="search-input grow">
                  <FolderOpen size={15} />
                  <input id="gamedir" className="input mono" value={gameDir} onChange={(e) => setGameDir(e.target.value)} placeholder="G:\SteamLibrary\steamapps\common\Melvor Idle 2" />
                </div>
                <button className="btn" onClick={saveDir} disabled={!settings.data || gameDir === (settings.data.game_dir ?? '')}>Save</button>
              </div>
            </div>
            {meta?.game_data && (
              <div className="muted small">
                {int(meta.game_data.items)} items · {int(meta.game_data.shop_purchases)} shop purchases · {date(meta.game_data.extracted_at)}
              </div>
            )}
            <div>
              <button className="btn" onClick={extract} disabled={extracting}>
                {extracting ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                Re-extract game data
              </button>
              <div className="faint small mt-8">Run this after a game patch. It reads the game's own files; nothing is typed in by hand.</div>
            </div>
          </div>
        </Card>
      </div>

      <Card
        title="Import character"
        sub={meta?.last_import ? `last: ${meta.last_import.character}, ${ago(meta.last_import.imported_at)}` : 'no import yet'}
        actions={
          <button className="btn primary" onClick={() => doImport()} disabled={imp.busy}>
            {imp.busy ? <Loader2 size={14} className="spin" /> : <Download size={14} />} Import newest save
          </button>
        }
      >
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 1.6fr) minmax(0, 1fr)' }}>
          <div>
            <div className="section-title">Local saves</div>
            {saves.error ? (
              <ErrorBox error={saves.error} onRetry={saves.reload} />
            ) : !saves.data ? (
              <SkeletonRows rows={3} />
            ) : !saves.data.length ? (
              <Empty title="No local saves found">Melvor Idle 2 saves live in %APPDATA%\Games By Malcs\Melvor Idle 2. Upload a .sav file instead.</Empty>
            ) : (
              <div className="list">
                {saves.data.map((s) => (
                  <div key={s.path} className="list-row">
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 550 }}>{s.character || 'Unknown character'}</div>
                      <div className="faint small ellipsis mono" title={s.path}>{s.path}</div>
                    </div>
                    <div className="muted small tnum" style={{ textAlign: 'right' }}>
                      <div>{ago(s.modified)}</div>
                      <div>{bytes(s.size)}</div>
                    </div>
                    <button className="btn sm" onClick={() => doImport(s.path)} disabled={imp.busy}>Import</button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="col">
            <div className="section-title">Upload a save file</div>
            <div
              className={`drop-zone ${over ? 'over' : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => file.current?.click()}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && file.current?.click()}
              onDragOver={(e) => (e.preventDefault(), setOver(true))}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                const f = e.dataTransfer.files[0];
                if (f) void doImport(undefined, f);
              }}
            >
              <Upload size={22} />
              <div style={{ fontWeight: 550, marginTop: 6 }}>Drop a .sav file here</div>
              <div className="small">or click to choose. The save is only read, never changed.</div>
            </div>
            <input
              ref={file}
              type="file"
              accept=".sav,application/octet-stream"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void doImport(undefined, f);
                e.target.value = '';
              }}
            />
            {lastResult && (
              <div className="note-box">
                <div style={{ color: 'var(--text)', fontWeight: 600 }}>Imported {lastResult.character}</div>
                <div>{int(lastResult.summary.bank_items)} bank items · {int(lastResult.summary.bank_value)} gp · {lastResult.summary.pets} pets · {lastResult.summary.completion_pct.toFixed(1)}% complete</div>
                {lastResult.notes?.length > 0 && (
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                    {lastResult.notes.map((n, i) => <li key={i}>{n}</li>)}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      </Card>

      <Card title="About">
        <dl className="kv" style={{ maxWidth: 520 }}>
          <dt>API</dt><dd>{MOCK ? 'mock data (VITE_MOCK=1)' : 'live server'}</dd>
          <dt>Data revision</dt><dd>{meta?.revision ?? '—'}</dd>
          <dt>Skills</dt><dd>{meta?.skills.length ?? '—'}</dd>
          <dt>Level cap</dt><dd>{meta?.level_cap ?? '—'}</dd>
        </dl>
      </Card>
    </div>
  );
}
