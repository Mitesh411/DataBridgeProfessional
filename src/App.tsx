/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Database,
  ListTodo,
  Columns,
  ArrowLeftRight,
  Plus,
  CheckCircle2,
  Info,
  Search,
  Eye,
  EyeOff,
  RefreshCw,
  Pause,
  XCircle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Lock,
  Link2,
  GripVertical,
  Activity,
  ShieldCheck,
  AlertTriangle,
  Check,
  UploadCloud,
  DownloadCloud,
  MousePointer2,
  X,
} from 'lucide-react';
import {apiFetch, downloadApiFile} from './api';
import {ApiAccessControl} from './components/ApiAccessControl';
import {
  diffSchemas,
  loadApprovedMappings,
  mappingLearningScope,
  saveApprovedMapping,
  suggestMappings,
  type MappingSuggestion,
} from './mappingIntelligence';
import {
  Step,
  type ColumnBinding,
  type MappingPlan,
  type MysqlForeignKeyRow,
  type MysqlTableRow,
  type MysqlColumnSchema,
  type PreflightReport,
  type VerificationPolicy,
  type VerificationPolicyMode,
  type VerificationReport,
  type DatabaseEngine,
  type QueuedMappingPlan,
} from './types';

type ConnectionFormState = {
  engine: DatabaseEngine;
  host: string;
  port: string;
  user: string;
  password: string;
  dbName: string;
};

export default function App() {
  const [currentStep, setCurrentStep] = useState<Step>('connection');
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);

  const [sourceA, setSourceA] = useState<ConnectionFormState>({
    engine: 'mysql',
    host: '',
    port: '3306',
    user: '',
    password: '',
    dbName: '',
  });
  const [destB, setDestB] = useState<ConnectionFormState>({
    engine: 'mysql',
    host: '',
    port: '3306',
    user: '',
    password: '',
    dbName: '',
  });

  const [selectedSourceTables, setSelectedSourceTables] = useState<Set<string>>(() => new Set());
  const [selectedTargetTables, setSelectedTargetTables] = useState<Set<string>>(() => new Set());

  const [mappingSnapshot, setMappingSnapshot] = useState<MappingPlan>({
    sourceTable: '',
    targetTable: '',
    columnBindings: {},
  });

  const [mappingQueue, setMappingQueue] = useState<QueuedMappingPlan[]>([]);

  const handleMappingSnapshotChange = useCallback((snap: MappingPlan) => {
    setMappingSnapshot(snap);
  }, []);

  const addMappingToQueue = useCallback((plan: MappingPlan) => {
    if (!plan.sourceTable || !plan.targetTable || Object.keys(plan.columnBindings).length === 0) return;
    setMappingQueue((q) => [...q, {...plan, id: crypto.randomUUID()}]);
  }, []);

  const removeMappingFromQueue = useCallback((id: string) => {
    setMappingQueue((q) => q.filter((p) => p.id !== id));
  }, []);

  const moveQueueItem = useCallback((id: string, dir: -1 | 1) => {
    setMappingQueue((q) => {
      const i = q.findIndex((x) => x.id === id);
      if (i < 0) return q;
      const j = i + dir;
      if (j < 0 || j >= q.length) return q;
      const next = [...q];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }, []);

  const steps: { id: Step; label: string; icon: React.ReactNode }[] = [
    { id: 'connection', label: 'Database Connection', icon: <Database size={20} /> },
    { id: 'tables', label: 'Table Listing', icon: <ListTodo size={20} /> },
    { id: 'mapping', label: 'Column Mapping', icon: <Columns size={20} /> },
    { id: 'transfer', label: 'Data Transfer', icon: <ArrowLeftRight size={20} /> },
  ];

  const handleNext = () => {
    if (currentStep === 'connection') setCurrentStep('tables');
    else if (currentStep === 'tables') setCurrentStep('mapping');
    else if (currentStep === 'mapping') setCurrentStep('transfer');
  };

  const handleBack = () => {
    if (currentStep === 'tables') setCurrentStep('connection');
    else if (currentStep === 'mapping') setCurrentStep('tables');
    else if (currentStep === 'transfer') setCurrentStep('mapping');
  };

  const startNewMigration = () => {
    setCurrentStep('connection');
    setSourceA({engine: 'mysql', host: '', port: '3306', user: '', password: '', dbName: ''});
    setDestB({engine: 'mysql', host: '', port: '3306', user: '', password: '', dbName: ''});
    setSelectedSourceTables(new Set());
    setSelectedTargetTables(new Set());
    setMappingSnapshot({sourceTable: '', targetTable: '', columnBindings: {}});
    setMappingQueue([]);
  };

  return (
    <div className="flex h-screen overflow-hidden bg-surface">
      {/* Sidebar */}
      <aside className={`flex flex-col bg-slate-50 border-r border-slate-200 transition-all duration-300 ${isSidebarOpen ? 'w-64' : 'w-20'}`}>
        <div className="p-6 flex flex-col gap-1">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg primary-gradient flex items-center justify-center text-white shadow-lg shrink-0">
              <Database size={20} fill="currentColor" />
            </div>
            {isSidebarOpen && (
              <div className="overflow-hidden whitespace-nowrap">
                <h1 className="text-xl font-black text-slate-900 tracking-tight">DataBridge Pro</h1>
                <p className="text-[10px] uppercase tracking-widest text-slate-500 font-bold">Enterprise Migration</p>
              </div>
            )}
          </div>
        </div>

        <nav className="flex-1 mt-4 px-3 space-y-1">
          {steps.map((step) => (
            <button
              key={step.id}
              onClick={() => setCurrentStep(step.id)}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${currentStep === step.id
                ? 'text-primary font-bold bg-slate-200/50 border-r-2 border-primary'
                : 'text-slate-500 hover:bg-slate-200/30'
                }`}
            >
              <div className="shrink-0">{step.icon}</div>
              {isSidebarOpen && <span className="text-sm tracking-tight">{step.label}</span>}
            </button>
          ))}
        </nav>

        <div className="p-4 mt-auto space-y-4">
          <button onClick={startNewMigration} className="w-full primary-gradient text-white rounded-lg py-3 font-bold text-sm shadow-md hover:brightness-110 active:scale-95 transition-all flex items-center justify-center gap-2">
            <Plus size={18} />
            {isSidebarOpen && "New Migration"}
          </button>

          <div className="flex items-center gap-3 p-2 bg-slate-100 rounded-xl">
            <div className="w-8 h-8 rounded-full bg-white text-slate-600 flex items-center justify-center text-[10px] font-bold shrink-0">LO</div>
            {isSidebarOpen && (
              <div className="overflow-hidden">
                <p className="text-xs font-bold text-slate-900 truncate">Migration workspace</p>
                <p className="text-[10px] text-slate-500 truncate">Token-based API access</p>
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Header */}
        <header className="h-16 flex items-center justify-between px-8 border-b border-slate-200 custom-glass sticky top-0 z-10">
          <p className="text-sm font-bold text-slate-700">Migration workspace</p>

          <div className="flex items-center gap-6">
            <ApiAccessControl />
            <div className="w-8 h-8 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center text-[10px] font-bold">DB</div>
          </div>
        </header>

        {/* Workspace */}
        <main className="flex-1 overflow-y-auto p-12 pb-32">
          <div className="max-w-6xl mx-auto">
            <AnimatePresence mode="wait">
              {currentStep === 'connection' && (
                <React.Fragment key="connection">
                  <ConnectionStep
                    sourceA={sourceA}
                    setSourceA={setSourceA}
                    destB={destB}
                    setDestB={setDestB}
                  />
                </React.Fragment>
              )}
              {currentStep === 'tables' && (
                <React.Fragment key="tables">
                  <TableListingStep
                    sourceA={sourceA}
                    destB={destB}
                    selectedSourceTables={selectedSourceTables}
                    setSelectedSourceTables={setSelectedSourceTables}
                    selectedTargetTables={selectedTargetTables}
                    setSelectedTargetTables={setSelectedTargetTables}
                  />
                </React.Fragment>
              )}
              {currentStep === 'mapping' && (
                <React.Fragment key="mapping">
                  <MappingStep
                    sourceA={sourceA}
                    destB={destB}
                    selectedSourceTables={selectedSourceTables}
                    selectedTargetTables={selectedTargetTables}
                    onMappingSnapshotChange={handleMappingSnapshotChange}
                    mappingQueue={mappingQueue}
                    onAddToQueue={addMappingToQueue}
                    onMoveQueueItem={moveQueueItem}
                    onRemoveFromQueue={removeMappingFromQueue}
                  />
                </React.Fragment>
              )}
              {currentStep === 'transfer' && (
                <React.Fragment key="transfer">
                  <TransferStep
                    sourceA={sourceA}
                    destB={destB}
                    mappingSnapshot={mappingSnapshot}
                    mappingQueue={mappingQueue}
                    onRemoveFromQueue={removeMappingFromQueue}
                    onMoveQueueItem={moveQueueItem}
                    selectedSourceTables={selectedSourceTables}
                    selectedTargetTables={selectedTargetTables}
                  />
                </React.Fragment>
              )}
            </AnimatePresence>
          </div>
        </main>

        {/* Footer */}
        <footer className="h-16 bg-white border-t border-slate-200 flex items-center justify-between px-12 fixed bottom-0 right-0 w-[calc(100%-16rem)] z-20 shadow-[0_-4px_20px_rgba(0,0,0,0.05)]">
          <button
            onClick={handleBack}
            disabled={currentStep === 'connection'}
            className="px-6 py-2 border border-slate-200 rounded-lg text-xs font-bold uppercase tracking-widest text-slate-500 hover:bg-slate-50 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
          >
            Back
          </button>

          <div className="flex items-center gap-6">
            <div className="text-right">
              <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">Progress</p>
              <div className="flex items-center gap-2">
                <div className="w-32 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-500"
                    style={{ width: currentStep === 'connection' ? '25%' : currentStep === 'tables' ? '50%' : currentStep === 'mapping' ? '75%' : '100%' }}
                  ></div>
                </div>
                <span className="text-xs font-black text-slate-700">
                  {currentStep === 'connection' ? '25%' : currentStep === 'tables' ? '50%' : currentStep === 'mapping' ? '75%' : '100%'}
                </span>
              </div>
            </div>

            <button
              type="button"
              title={
                currentStep === 'tables' &&
                  (selectedSourceTables.size === 0 || selectedTargetTables.size === 0)
                  ? 'Select at least one source table and one target table'
                  : undefined
              }
              onClick={handleNext}
              disabled={
                currentStep === 'transfer' ||
                (currentStep === 'tables' &&
                  (selectedSourceTables.size === 0 || selectedTargetTables.size === 0))
              }
              className="primary-gradient text-white px-8 py-2.5 rounded-lg text-sm font-bold shadow-lg hover:brightness-110 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center gap-2"
            >
              {currentStep === 'mapping' ? 'Initiate Transfer' : 'Next Step'}
              <ArrowRight size={16} />
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

type ConnectionTestState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; message: string }
  | { status: 'err'; message: string };

async function fetchMysqlTableList(
  form: ConnectionFormState,
): Promise<{ ok: true; tables: MysqlTableRow[] } | { ok: false; message: string }> {
  const res = await apiFetch('/api/list-tables', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
        engine: form.engine,
      host: form.host.trim(),
      port: form.port,
      user: form.user,
      password: form.password,
      database: form.dbName.trim(),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    message?: string;
    tables?: MysqlTableRow[];
  };
  if (!res.ok || !data.ok || !Array.isArray(data.tables)) {
    return { ok: false, message: data.message ?? 'Failed to list tables.' };
  }
  return { ok: true, tables: data.tables };
}

async function fetchMysqlTableSchema(
  form: ConnectionFormState,
  tableName: string,
): Promise<
  { ok: true; columns: MysqlColumnSchema[] } | { ok: false; message: string }
> {
  const res = await apiFetch('/api/table-schema', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      engine: form.engine,
      host: form.host.trim(),
      port: form.port,
      user: form.user,
      password: form.password,
      database: form.dbName.trim(),
      table: tableName.trim(),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    message?: string;
    columns?: MysqlColumnSchema[];
  };
  if (!res.ok || data.ok === false || !Array.isArray(data.columns)) {
    return { ok: false, message: data.message ?? 'Failed to load table schema.' };
  }
  return { ok: true, columns: data.columns };
}

async function fetchMysqlForeignKeys(
  form: ConnectionFormState,
  tableName: string,
): Promise<
  { ok: true; foreignKeys: MysqlForeignKeyRow[] } | { ok: false; message: string }
> {
  const res = await apiFetch('/api/table-foreign-keys', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      engine: form.engine,
      host: form.host.trim(),
      port: form.port,
      user: form.user,
      password: form.password,
      database: form.dbName.trim(),
      table: tableName.trim(),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    message?: string;
    foreignKeys?: MysqlForeignKeyRow[];
  };
  if (!res.ok || data.ok === false || !Array.isArray(data.foreignKeys)) {
    return {ok: false, message: data.message ?? 'Failed to load foreign keys.'};
  }
  return {ok: true, foreignKeys: data.foreignKeys};
}

function formatSchemaDefault(value: string | null): string {
  if (value === null) return '—';
  const s = String(value);
  return s.length > 56 ? `${s.slice(0, 53)}…` : s;
}

function formatByteSize(bytes: number | null): string {
  if (bytes == null || Number.isNaN(bytes)) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes;
  let u = 0;
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024;
    u++;
  }
  const rounded = u === 0 ? Math.round(n) : n >= 10 ? Math.round(n) : Math.round(n * 10) / 10;
  return `${rounded} ${units[u]}`;
}

function formatRowEstimate(n: number | null): string {
  if (n == null || Number.isNaN(n)) return '—';
  return n.toLocaleString();
}

async function postMysqlConnectionTest(
  form: ConnectionFormState,
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  try {
    const res = await apiFetch('/api/test-db-connection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        engine: form.engine,
        host: form.host.trim(),
        port: form.port,
        user: form.user,
        password: form.password,
        database: form.dbName.trim(),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
    if (!res.ok || !data.ok) {
      return { ok: false, message: data.message ?? 'Connection failed.' };
    }
    return { ok: true, message: data.message ?? 'Connection successful.' };
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Could not reach the test service.',
    };
  }
}

type MappedTransferJobResult = {
  sourceTable: string;
  targetTable: string;
  sourceRows: number;
  insertedRows: number;
  skippedRows?: number;
  failedRows?: number;
  updatedRows?: number;
  durationMs?: number;
};

type MigrationJobStatus = {
  id: string;
  state:
    | 'Draft'
    | 'Validating'
    | 'Ready'
    | 'Queued'
    | 'Running'
    | 'Verifying'
    | 'AwaitingApproval'
    | 'Paused'
    | 'Failed'
    | 'Completed'
    | 'Cancelled';
  totalRows: number;
  processedRows: number;
  insertedRows: number;
  skippedRows: number;
  currentJobIndex: number;
  pauseRequested: boolean;
  cancelRequested: boolean;
  error?: string;
  verificationPolicy?: VerificationPolicy;
  verification?: VerificationReport;
  results: MappedTransferJobResult[];
};

async function postPreflight(
  sourceA: ConnectionFormState,
  destB: ConnectionFormState,
  jobs: MappingPlan[],
  onDuplicate: 'error' | 'ignore',
): Promise<{ok: true; report: PreflightReport} | {ok: false; message: string}> {
  try {
    const response = await apiFetch('/api/preflight', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        source: {
          engine: sourceA.engine,
          host: sourceA.host.trim(),
          port: sourceA.port,
          user: sourceA.user,
          password: sourceA.password,
          database: sourceA.dbName.trim(),
        },
        destination: {
          engine: destB.engine,
          host: destB.host.trim(),
          port: destB.port,
          user: destB.user,
          password: destB.password,
          database: destB.dbName.trim(),
        },
        jobs,
        onDuplicate,
      }),
    });
    const data = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      report?: PreflightReport;
    };
    if (!response.ok || !data.ok || !data.report) {
      return {ok: false, message: data.message ?? 'Preflight could not be completed.'};
    }
    return {ok: true, report: data.report};
  } catch (error) {
    return {ok: false, message: error instanceof Error ? error.message : 'Could not reach the preflight service.'};
  }
}

async function postMappedTransfer(
  sourceA: ConnectionFormState,
  destB: ConnectionFormState,
  jobs: MappingPlan[],
  opts?: {
    onDuplicate?: 'error' | 'ignore';
    allowBlockingFindings?: boolean;
    approvedBlockingFingerprint?: string;
    verificationPolicy?: VerificationPolicy;
  },
): Promise<
  | { ok: true; jobId: string }
  | { ok: false; message: string; preflight?: PreflightReport }
> {
  const onDuplicate = opts?.onDuplicate === 'ignore' ? 'ignore' : 'error';
  try {
    const res = await apiFetch('/api/mapped-transfer', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        source: {
          engine: sourceA.engine,
          host: sourceA.host.trim(),
          port: sourceA.port,
          user: sourceA.user,
          password: sourceA.password,
          database: sourceA.dbName.trim(),
        },
        destination: {
          engine: destB.engine,
          host: destB.host.trim(),
          port: destB.port,
          user: destB.user,
          password: destB.password,
          database: destB.dbName.trim(),
        },
        jobs: jobs.map(({sourceTable, targetTable, columnBindings, rowFilter}) => ({
          sourceTable,
          targetTable,
          columnBindings,
          rowFilter,
        })),
        batchSize: 500,
        onDuplicate,
        allowBlockingFindings: opts?.allowBlockingFindings === true,
        approvedBlockingFingerprint: opts?.approvedBlockingFingerprint,
        verificationPolicy: opts?.verificationPolicy,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      jobId?: string;
      preflight?: PreflightReport;
    };
    if (!res.ok || data.ok === false) {
      return {ok: false, message: data.message ?? 'Transfer failed.', preflight: data.preflight};
    }
    if (!data.jobId) return {ok: false, message: 'Invalid server response (missing job ID).'};
    return {ok: true, jobId: data.jobId};
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Could not reach the transfer service.',
    };
  }
}

async function postMigrationJobAction(
  jobId: string,
  action: 'pause' | 'cancel' | 'resume',
  opts: {
    onDuplicate?: 'error' | 'ignore';
    allowBlockingFindings?: boolean;
    approvedBlockingFingerprint?: string;
  } = {},
): Promise<{ok: true} | {ok: false; message: string; preflight?: PreflightReport}> {
  try {
    const response = await apiFetch(`/api/migration-jobs/${jobId}/${action}`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        onDuplicate: opts.onDuplicate ?? 'error',
        allowBlockingFindings: opts.allowBlockingFindings === true,
        approvedBlockingFingerprint: opts.approvedBlockingFingerprint,
      }),
    });
    const data = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      preflight?: PreflightReport;
    };
    if (!response.ok || !data.ok) {
      return {ok: false, message: data.message ?? `Could not ${action} migration job.`, preflight: data.preflight};
    }
    return {ok: true};
  } catch (error) {
    return {ok: false, message: error instanceof Error ? error.message : `Could not ${action} migration job.`};
  }
}

/**
 * Re-runs verification with the job's stored policy. The server only allows a policy to be made
 * stricter after creation, so the UI never sends its local policy selection here.
 */
async function postVerifyJob(
  jobId: string,
): Promise<{ok: true; job: MigrationJobStatus} | {ok: false; message: string}> {
  try {
    const response = await apiFetch(`/api/migration-jobs/${jobId}/verify`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({}),
    });
    const data = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      job?: MigrationJobStatus;
    };
    if (!response.ok || !data.ok || !data.job) {
      return {ok: false, message: data.message ?? 'Could not run post-transfer verification.'};
    }
    return {ok: true, job: data.job};
  } catch (error) {
    return {ok: false, message: error instanceof Error ? error.message : 'Could not run post-transfer verification.'};
  }
}

async function postApproveVerification(
  jobId: string,
  approvedMismatchFingerprint: string,
): Promise<{ok: true; job: MigrationJobStatus} | {ok: false; message: string}> {
  try {
    const response = await apiFetch(`/api/migration-jobs/${jobId}/approve-verification`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({approvedMismatchFingerprint}),
    });
    const data = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      job?: MigrationJobStatus;
    };
    if (!response.ok || !data.ok || !data.job) {
      return {ok: false, message: data.message ?? 'Could not approve verification findings.'};
    }
    return {ok: true, job: data.job};
  } catch (error) {
    return {ok: false, message: error instanceof Error ? error.message : 'Could not approve verification findings.'};
  }
}

type ConnectionStepProps = {
  sourceA: ConnectionFormState;
  setSourceA: React.Dispatch<React.SetStateAction<ConnectionFormState>>;
  destB: ConnectionFormState;
  setDestB: React.Dispatch<React.SetStateAction<ConnectionFormState>>;
};

function ConnectionStep({ sourceA, setSourceA, destB, setDestB }: ConnectionStepProps) {
  const [showPassA, setShowPassA] = useState(false);
  const [showPassB, setShowPassB] = useState(false);

  const [sourceATest, setSourceATest] = useState<ConnectionTestState>({ status: 'idle' });
  const [destBTest, setDestBTest] = useState<ConnectionTestState>({ status: 'idle' });

  const testSourceA = async () => {
    setSourceATest({ status: 'loading' });
    const r = await postMysqlConnectionTest(sourceA);
    if (r.ok) {
      setSourceATest({ status: 'ok', message: r.message });
    } else {
      setSourceATest({ status: 'err', message: r.message });
    }
  };

  const testDestB = async () => {
    setDestBTest({ status: 'loading' });
    const r = await postMysqlConnectionTest(destB);
    if (r.ok) {
      setDestBTest({ status: 'ok', message: r.message });
    } else {
      setDestBTest({ status: 'err', message: r.message });
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -20 }}
      className="space-y-10"
    >
      <div className="mb-10">
        <h2 className="text-3xl font-extrabold tracking-tight text-slate-900 mb-2">Configure Connection</h2>
        <p className="text-slate-500 text-lg">Establish a secure link between your source and destination infrastructure.</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-10">
        {/* Source Card */}
        <div className="bg-white rounded-xl p-8 shadow-sm border border-slate-200">
          <div className="flex items-center gap-3 mb-8">
            <div className="w-10 h-10 rounded-lg bg-slate-100 flex items-center justify-center text-primary">
              <UploadCloud size={24} />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900">Database Source (A)</h3>
              <p className="text-xs text-slate-500 uppercase tracking-wider font-semibold">Origin Server</p>
            </div>
          </div>

          <div className="space-y-5">
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1.5 uppercase tracking-tighter">Database Engine</label>
              <select
                value={sourceA.engine}
                onChange={(e) => setSourceA((s) => ({
                  ...s,
                  engine: e.target.value as DatabaseEngine,
                  port: e.target.value === 'postgresql' ? '5432' : e.target.value === 'sqlserver' ? '1433' : '3306',
                }))}
                className="w-full bg-slate-50 border-none rounded-lg text-sm px-4 py-3 focus:ring-2 focus:ring-primary/20"
              >
                <option value="mysql">MySQL</option>
                <option value="mariadb">MariaDB</option>
                <option value="postgresql">PostgreSQL</option>
                <option value="sqlserver">SQL Server</option>
              </select>
            </div>
            <div className="grid grid-cols-4 gap-4">
              <div className="col-span-3">
                <label className="block text-xs font-bold text-slate-500 mb-1.5 uppercase tracking-tighter">Host Address</label>
                <input
                  type="text"
                  value={sourceA.host}
                  onChange={(e) => setSourceA((s) => ({ ...s, host: e.target.value }))}
                  placeholder="e.g. production-db.internal"
                  className="w-full bg-slate-50 border-none rounded-lg text-sm px-4 py-3 focus:ring-2 focus:ring-primary/20 transition-all"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1.5 uppercase tracking-tighter">Port</label>
                <input
                  type="text"
                  value={sourceA.port}
                  onChange={(e) => setSourceA((s) => ({ ...s, port: e.target.value }))}
                  placeholder="3306"
                  className="w-full bg-slate-50 border-none rounded-lg text-sm px-4 py-3 focus:ring-2 focus:ring-primary/20 transition-all"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1.5 uppercase tracking-tighter">Username</label>
              <input
                type="text"
                value={sourceA.user}
                onChange={(e) => setSourceA((s) => ({ ...s, user: e.target.value }))}
                placeholder="admin_user"
                className="w-full bg-slate-50 border-none rounded-lg text-sm px-4 py-3 focus:ring-2 focus:ring-primary/20 transition-all"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1.5 uppercase tracking-tighter">Password</label>
              <div className="relative">
                <input
                  type={showPassA ? "text" : "password"}
                  value={sourceA.password}
                  onChange={(e) => setSourceA((s) => ({ ...s, password: e.target.value }))}
                  className="w-full bg-slate-50 border-none rounded-lg text-sm px-4 py-3 focus:ring-2 focus:ring-primary/20 transition-all"
                />
                <button
                  type="button"
                  onClick={() => setShowPassA(!showPassA)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-primary transition-colors"
                >
                  {showPassA ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1.5 uppercase tracking-tighter">Database Name</label>
              <input
                type="text"
                value={sourceA.dbName}
                onChange={(e) => setSourceA((s) => ({ ...s, dbName: e.target.value }))}
                placeholder="primary_warehouse_v1"
                className="w-full bg-slate-50 border-none rounded-lg text-sm px-4 py-3 focus:ring-2 focus:ring-primary/20 transition-all"
              />
            </div>
            <div className="pt-4 space-y-3">
              <button
                type="button"
                onClick={testSourceA}
                disabled={sourceATest.status === 'loading'}
                className="w-full flex items-center justify-center gap-2 border border-primary text-primary hover:bg-slate-50 disabled:opacity-60 disabled:cursor-not-allowed transition-all rounded-lg py-3 text-sm font-bold"
              >
                <RefreshCw size={18} className={sourceATest.status === 'loading' ? 'animate-spin' : ''} />
                {sourceATest.status === 'loading' ? 'Testing…' : 'Test Connection'}
              </button>
              {sourceATest.status === 'ok' && (
                <p className="text-sm text-emerald-700 flex items-center gap-2">
                  <CheckCircle2 size={16} className="shrink-0" />
                  {sourceATest.message}
                </p>
              )}
              {sourceATest.status === 'err' && (
                <p className="text-sm text-red-700 flex items-start gap-2">
                  <XCircle size={16} className="shrink-0 mt-0.5" />
                  <span>{sourceATest.message}</span>
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Destination Card */}
        <div className="bg-white rounded-xl p-8 shadow-sm border border-slate-200">
          <div className="flex items-center gap-3 mb-8">
            <div className="w-10 h-10 rounded-lg bg-slate-100 flex items-center justify-center text-primary">
              <DownloadCloud size={24} />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900">Database Destination (B)</h3>
              <p className="text-xs text-slate-500 uppercase tracking-wider font-semibold">Target Environment</p>
            </div>
          </div>

          <div className="space-y-5">
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1.5 uppercase tracking-tighter">Database Engine</label>
              <select
                value={destB.engine}
                onChange={(e) => setDestB((s) => ({
                  ...s,
                  engine: e.target.value as DatabaseEngine,
                  port: e.target.value === 'postgresql' ? '5432' : e.target.value === 'sqlserver' ? '1433' : '3306',
                }))}
                className="w-full bg-slate-50 border-none rounded-lg text-sm px-4 py-3 focus:ring-2 focus:ring-primary/20"
              >
                <option value="mysql">MySQL</option>
                <option value="mariadb">MariaDB</option>
                <option value="postgresql">PostgreSQL</option>
                <option value="sqlserver">SQL Server</option>
              </select>
            </div>
            <div className="grid grid-cols-4 gap-4">
              <div className="col-span-3">
                <label className="block text-xs font-bold text-slate-500 mb-1.5 uppercase tracking-tighter">Host Address</label>
                <input
                  type="text"
                  value={destB.host}
                  onChange={(e) => setDestB((s) => ({ ...s, host: e.target.value }))}
                  placeholder="e.g. azure-target.cloud"
                  className="w-full bg-slate-50 border-none rounded-lg text-sm px-4 py-3 focus:ring-2 focus:ring-primary/20 transition-all"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-500 mb-1.5 uppercase tracking-tighter">Port</label>
                <input
                  type="text"
                  value={destB.port}
                  onChange={(e) => setDestB((s) => ({ ...s, port: e.target.value }))}
                  placeholder="3306"
                  className="w-full bg-slate-50 border-none rounded-lg text-sm px-4 py-3 focus:ring-2 focus:ring-primary/20 transition-all"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1.5 uppercase tracking-tighter">Username</label>
              <input
                type="text"
                value={destB.user}
                onChange={(e) => setDestB((s) => ({ ...s, user: e.target.value }))}
                placeholder="migrator_svc"
                className="w-full bg-slate-50 border-none rounded-lg text-sm px-4 py-3 focus:ring-2 focus:ring-primary/20 transition-all"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1.5 uppercase tracking-tighter">Password</label>
              <div className="relative">
                <input
                  type={showPassB ? "text" : "password"}
                  value={destB.password}
                  onChange={(e) => setDestB((s) => ({ ...s, password: e.target.value }))}
                  placeholder="••••••••"
                  className="w-full bg-slate-50 border-none rounded-lg text-sm px-4 py-3 focus:ring-2 focus:ring-primary/20 transition-all"
                />
                <button
                  type="button"
                  onClick={() => setShowPassB(!showPassB)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-primary transition-colors"
                >
                  {showPassB ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-500 mb-1.5 uppercase tracking-tighter">Database Name</label>
              <input
                type="text"
                value={destB.dbName}
                onChange={(e) => setDestB((s) => ({ ...s, dbName: e.target.value }))}
                placeholder="analytics_replica"
                className="w-full bg-slate-50 border-none rounded-lg text-sm px-4 py-3 focus:ring-2 focus:ring-primary/20 transition-all"
              />
            </div>
            <div className="pt-4 space-y-3">
              <button
                type="button"
                onClick={testDestB}
                disabled={destBTest.status === 'loading'}
                className="w-full flex items-center justify-center gap-2 border border-primary text-primary hover:bg-slate-50 disabled:opacity-60 disabled:cursor-not-allowed transition-all rounded-lg py-3 text-sm font-bold"
              >
                <RefreshCw size={18} className={destBTest.status === 'loading' ? 'animate-spin' : ''} />
                {destBTest.status === 'loading' ? 'Testing…' : 'Test Connection'}
              </button>
              {destBTest.status === 'ok' && (
                <p className="text-sm text-emerald-700 flex items-center gap-2">
                  <CheckCircle2 size={16} className="shrink-0" />
                  {destBTest.message}
                </p>
              )}
              {destBTest.status === 'err' && (
                <p className="text-sm text-red-700 flex items-start gap-2">
                  <XCircle size={16} className="shrink-0 mt-0.5" />
                  <span>{destBTest.message}</span>
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="bg-slate-100/50 p-6 rounded-xl flex gap-4 items-start border border-slate-200">
        <Info className="text-primary shrink-0 mt-0.5" size={20} />
        <div>
          <p className="text-sm font-bold text-slate-900">Connection security guidance</p>
          <p className="text-xs text-slate-500 mt-1 leading-relaxed">
            Run this local development service only on a trusted network. Use least-privilege database accounts and private network access. MySQL TLS is not configured by this middleware.
          </p>
        </div>
      </div>
    </motion.div>
  );
}

type TableListingStepProps = {
  sourceA: ConnectionFormState;
  destB: ConnectionFormState;
  selectedSourceTables: Set<string>;
  setSelectedSourceTables: React.Dispatch<React.SetStateAction<Set<string>>>;
  selectedTargetTables: Set<string>;
  setSelectedTargetTables: React.Dispatch<React.SetStateAction<Set<string>>>;
};

function TableListingStep({
  sourceA,
  destB,
  selectedSourceTables,
  setSelectedSourceTables,
  selectedTargetTables,
  setSelectedTargetTables,
}: TableListingStepProps) {
  const [isLoading, setIsLoading] = useState(true);
  const [sourceRows, setSourceRows] = useState<MysqlTableRow[]>([]);
  const [targetRows, setTargetRows] = useState<MysqlTableRow[]>([]);
  const [sourceErr, setSourceErr] = useState<string | null>(null);
  const [targetErr, setTargetErr] = useState<string | null>(null);
  const [filterSource, setFilterSource] = useState('');
  const [filterTarget, setFilterTarget] = useState('');

  const [schemaDialog, setSchemaDialog] = useState<null | {
    side: 'source' | 'target';
    form: ConnectionFormState;
    tableName: string;
  }>(null);

  type SchemaFetchState =
    | 'idle'
    | 'loading'
    | { error: string }
    | { columns: MysqlColumnSchema[] };

  const [schemaFetch, setSchemaFetch] = useState<SchemaFetchState>('idle');

  useEffect(() => {
    if (!schemaDialog) {
      setSchemaFetch('idle');
      return;
    }
    setSchemaFetch('loading');
    let cancelled = false;
    fetchMysqlTableSchema(schemaDialog.form, schemaDialog.tableName).then((r) => {
      if (cancelled) return;
      if (r.ok === false) setSchemaFetch({ error: r.message });
      else setSchemaFetch({ columns: r.columns });
    });
    return () => {
      cancelled = true;
    };
  }, [schemaDialog]);

  useEffect(() => {
    if (!schemaDialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSchemaDialog(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [schemaDialog]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setIsLoading(true);
      setSourceErr(null);
      setTargetErr(null);
      const [src, tgt] = await Promise.all([fetchMysqlTableList(sourceA), fetchMysqlTableList(destB)]);
      if (cancelled) return;
      setIsLoading(false);
      if (src.ok === false) {
        setSourceRows([]);
        setSourceErr(src.message);
      } else {
        setSourceRows(src.tables);
      }
      if (tgt.ok === false) {
        setTargetRows([]);
        setTargetErr(tgt.message);
      } else {
        setTargetRows(tgt.tables);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sourceA, destB]);

  const filterName = (q: string, name: string) => {
    if (!q.trim()) return true;
    return name.toLowerCase().includes(q.trim().toLowerCase());
  };

  const visibleSource = sourceRows.filter((t) => filterName(filterSource, t.name));
  const visibleTarget = targetRows.filter((t) => filterName(filterTarget, t.name));

  const toggleSource = (name: string) => {
    setSelectedSourceTables((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const toggleTarget = (name: string) => {
    setSelectedTargetTables((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const targetHasSameName = (name: string) => sourceRows.some((s) => s.name === name);

  return (
    <motion.div
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -20 }}
      className="space-y-8"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-3xl font-extrabold tracking-tight text-slate-900">Select Migration Entities</h2>
        <p className="text-slate-500 text-lg">
          Tables listed from each MySQL database (schema) you configured on the connection step:{' '}
          <span className="font-semibold text-slate-700">{sourceA.dbName}</span> →{' '}
          <span className="font-semibold text-slate-700">{destB.dbName}</span>.
        </p>
        {!isLoading && (!sourceErr || !targetErr) && (
          <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            {!sourceErr && (
              <p className="text-slate-600 flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-primary/8 border border-primary/15 px-3 py-1.5">
                  <Database className="text-primary" size={14} />
                  <span className="font-bold tabular-nums text-slate-900">{sourceRows.length}</span>
                  <span className="text-slate-600">
                    {sourceRows.length === 1 ? 'table' : 'tables'} in <span className="font-medium text-slate-800">{sourceA.dbName}</span>
                  </span>
                </span>
              </p>
            )}
            {!targetErr && (
              <p className="text-slate-600 flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 border border-emerald-100 px-3 py-1.5">
                  <RefreshCw className="text-emerald-700" size={14} />
                  <span className="font-bold tabular-nums text-slate-900">{targetRows.length}</span>
                  <span className="text-slate-600">
                    {targetRows.length === 1 ? 'table' : 'tables'} in <span className="font-medium text-slate-800">{destB.dbName}</span>
                  </span>
                </span>
              </p>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 h-[600px]">
        {/* Source Column */}
        <div className="flex flex-col bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden min-h-0">
          <div className="p-5 border-b border-slate-100 bg-slate-50 flex flex-col gap-4 shrink-0">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <Database className="text-primary shrink-0" size={18} />
                <span className="font-bold text-slate-900 tracking-tight truncate" title={sourceA.dbName}>
                  Source: {sourceA.dbName}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!isLoading && !sourceErr && (
                  <span
                    className="text-xs font-bold tabular-nums text-slate-700 bg-white border border-slate-200 px-2.5 py-1 rounded-md shadow-sm"
                    title="Base tables in this database"
                  >
                    {sourceRows.length} {sourceRows.length === 1 ? 'table' : 'tables'}
                  </span>
                )}
                <span className="text-[10px] bg-primary/10 text-primary px-2 py-0.5 rounded font-bold uppercase">
                  MySQL
                </span>
              </div>
            </div>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
              <input
                type="text"
                value={filterSource}
                onChange={(e) => setFilterSource(e.target.value)}
                placeholder="Filter tables..."
                className="w-full bg-white border-slate-200 rounded-lg pl-10 pr-4 py-2 text-sm focus:ring-2 focus:ring-primary/20"
              />
            </div>
            {filterSource.trim() && !isLoading && !sourceErr && sourceRows.length > 0 && (
              <p className="text-[11px] text-slate-500 -mt-1">
                Showing <span className="font-semibold text-slate-700 tabular-nums">{visibleSource.length}</span> of{' '}
                <span className="tabular-nums">{sourceRows.length}</span>
              </p>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1 min-h-0">
            {isLoading && (
              <div className="flex items-center justify-center gap-2 py-12 text-slate-500 text-sm">
                <RefreshCw className="animate-spin" size={18} />
                Loading tables…
              </div>
            )}
            {!isLoading && sourceErr && (
              <p className="text-sm text-red-700 px-3 py-2">{sourceErr}</p>
            )}
            {!isLoading && !sourceErr && visibleSource.length === 0 && (
              <p className="text-sm text-slate-500 px-3 py-6 text-center">No tables in this schema.</p>
            )}
            {!isLoading &&
              !sourceErr &&
              visibleSource.map((table) => {
                const selected = selectedSourceTables.has(table.name);
                return (
                  <div
                    key={`src-${table.schema}-${table.name}`}
                    className={`flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${selected ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
                  >
                    <button
                      type="button"
                      aria-label={selected ? 'Deselect table' : 'Select table'}
                      onClick={() => toggleSource(table.name)}
                      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-all ${selected ? 'bg-primary border-primary text-white' : 'border-slate-300 bg-white'}`}
                    >
                      {selected && <Check size={12} strokeWidth={4} />}
                    </button>
                    <button
                      type="button"
                      title="View column types and keys"
                      onClick={() =>
                        setSchemaDialog({ side: 'source', form: sourceA, tableName: table.name })
                      }
                      className="flex flex-col flex-1 min-w-0 text-left rounded-lg -my-1 py-1 px-1 hover:bg-slate-200/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                    >
                      <span className={`text-sm font-semibold truncate ${selected ? 'text-slate-900' : 'text-slate-600'}`}>
                        {table.name}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {formatByteSize(table.sizeBytes)} • {formatRowEstimate(table.rows)} rows
                      </span>
                    </button>
                    {selected && <CheckCircle2 className="text-primary shrink-0" size={16} fill="currentColor" />}
                  </div>
                );
              })}
          </div>
        </div>

        {/* Target Column */}
        <div className="flex flex-col bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden min-h-0">
          <div className="p-5 border-b border-slate-100 bg-slate-50 flex flex-col gap-4 shrink-0">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <RefreshCw className="text-tertiary shrink-0" size={18} />
                <span className="font-bold text-slate-900 tracking-tight truncate" title={destB.dbName}>
                  Target: {destB.dbName}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!isLoading && !targetErr && (
                  <span
                    className="text-xs font-bold tabular-nums text-slate-700 bg-white border border-slate-200 px-2.5 py-1 rounded-md shadow-sm"
                    title="Base tables in this database"
                  >
                    {targetRows.length} {targetRows.length === 1 ? 'table' : 'tables'}
                  </span>
                )}
                <span className="text-[10px] bg-tertiary/10 text-tertiary px-2 py-0.5 rounded font-bold uppercase">
                  MySQL
                </span>
              </div>
            </div>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
              <input
                type="text"
                value={filterTarget}
                onChange={(e) => setFilterTarget(e.target.value)}
                placeholder="Search target tables..."
                className="w-full bg-white border-slate-200 rounded-lg pl-10 pr-4 py-2 text-sm focus:ring-2 focus:ring-tertiary/20"
              />
            </div>
            {filterTarget.trim() && !isLoading && !targetErr && targetRows.length > 0 && (
              <p className="text-[11px] text-slate-500 -mt-1">
                Showing <span className="font-semibold text-slate-700 tabular-nums">{visibleTarget.length}</span> of{' '}
                <span className="tabular-nums">{targetRows.length}</span>
              </p>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1 min-h-0">
            {isLoading && (
              <div className="flex items-center justify-center gap-2 py-12 text-slate-500 text-sm">
                <RefreshCw className="animate-spin" size={18} />
                Loading tables…
              </div>
            )}
            {!isLoading && targetErr && (
              <p className="text-sm text-red-700 px-3 py-2">{targetErr}</p>
            )}
            {!isLoading && !targetErr && visibleTarget.length === 0 && (
              <p className="text-sm text-slate-500 px-3 py-6 text-center">No tables in this schema.</p>
            )}
            {!isLoading &&
              !targetErr &&
              visibleTarget.map((table) => {
                const selected = selectedTargetTables.has(table.name);
                const existsOnSource = targetHasSameName(table.name);
                return (
                  <div
                    key={`tgt-${table.schema}-${table.name}`}
                    className={`flex items-center gap-3 px-4 py-3 rounded-lg transition-all ${existsOnSource ? 'opacity-90' : ''} ${selected ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
                  >
                    <button
                      type="button"
                      aria-label={selected ? 'Deselect table' : 'Select table'}
                      onClick={() => toggleTarget(table.name)}
                      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-all ${selected ? 'bg-tertiary border-tertiary text-white' : 'border-slate-300 bg-white'}`}
                    >
                      {selected && <Check size={12} strokeWidth={4} />}
                    </button>
                    <button
                      type="button"
                      title="View column types and keys"
                      onClick={() =>
                        setSchemaDialog({ side: 'target', form: destB, tableName: table.name })
                      }
                      className="flex flex-col flex-1 min-w-0 text-left rounded-lg -my-1 py-1 px-1 hover:bg-slate-200/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-tertiary/30"
                    >
                      <span className="text-sm font-semibold text-slate-900 truncate">{table.name}</span>
                      <span className="text-[10px] text-slate-400">
                        Schema: {table.schema} • {formatRowEstimate(table.rows)} rows • {formatByteSize(table.sizeBytes)}
                        {existsOnSource ? ' • also on source' : ''}
                      </span>
                    </button>
                    {existsOnSource ? <Lock size={14} className="text-slate-400 shrink-0" /> : <RefreshCw size={14} className="text-tertiary shrink-0" />}
                  </div>
                );
              })}
          </div>
        </div>
      </div>

      {schemaDialog && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="table-schema-dialog-title"
          onClick={() => setSchemaDialog(null)}
        >
          <div
            className="bg-white rounded-xl shadow-2xl max-w-5xl w-full max-h-[min(90vh,900px)] flex flex-col border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 p-5 border-b border-slate-100 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <Columns className="text-primary shrink-0" size={20} />
                  <h3 id="table-schema-dialog-title" className="text-lg font-bold text-slate-900">
                    Table schema
                  </h3>
                  <span
                    className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded ${schemaDialog.side === 'source' ? 'bg-primary/10 text-primary' : 'bg-emerald-100 text-emerald-800'}`}
                  >
                    {schemaDialog.side === 'source' ? 'Source' : 'Target'}
                  </span>
                </div>
                <p className="text-sm text-slate-600 mt-2 font-mono break-all">
                  {schemaDialog.form.dbName}.{schemaDialog.tableName}
                </p>
              </div>
              <button
                type="button"
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition-colors"
                aria-label="Close"
                onClick={() => setSchemaDialog(null)}
              >
                <X size={20} />
              </button>
            </div>

            <div className="flex-1 overflow-auto min-h-0">
              {schemaFetch === 'loading' && (
                <div className="flex items-center justify-center gap-2 py-16 text-slate-500 text-sm">
                  <RefreshCw className="animate-spin" size={20} />
                  Loading columns…
                </div>
              )}
              {schemaFetch !== 'loading' && schemaFetch !== 'idle' && 'error' in schemaFetch && (
                <p className="p-6 text-sm text-red-700">{schemaFetch.error}</p>
              )}
              {schemaFetch !== 'loading' &&
                schemaFetch !== 'idle' &&
                'columns' in schemaFetch &&
                schemaFetch.columns.length === 0 && (
                  <p className="p-6 text-sm text-slate-500">No columns found for this table.</p>
                )}
              {schemaFetch !== 'loading' &&
                schemaFetch !== 'idle' &&
                'columns' in schemaFetch &&
                schemaFetch.columns.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
                          <th className="px-4 py-3 font-bold whitespace-nowrap">#</th>
                          <th className="px-4 py-3 font-bold whitespace-nowrap">Column</th>
                          <th className="px-4 py-3 font-bold whitespace-nowrap">Type</th>
                          <th className="px-4 py-3 font-bold whitespace-nowrap">Null</th>
                          <th className="px-4 py-3 font-bold whitespace-nowrap">Key</th>
                          <th className="px-4 py-3 font-bold whitespace-nowrap">Default</th>
                          <th className="px-4 py-3 font-bold whitespace-nowrap">Extra</th>
                          <th className="px-4 py-3 font-bold whitespace-nowrap min-w-[100px]">Comment</th>
                        </tr>
                      </thead>
                      <tbody>
                        {schemaFetch.columns.map((col) => (
                          <tr
                            key={`${col.ordinal}-${col.columnName}`}
                            className="border-b border-slate-100 hover:bg-slate-50/90"
                          >
                            <td className="px-4 py-2.5 text-slate-400 tabular-nums align-top">{col.ordinal}</td>
                            <td className="px-4 py-2.5 font-semibold text-slate-900 align-top">{col.columnName}</td>
                            <td className="px-4 py-2.5 font-mono text-xs text-slate-800 align-top whitespace-nowrap">
                              {col.columnType}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600 align-top whitespace-nowrap">
                              {col.isNullable === 'YES' ? 'Yes' : 'No'}
                            </td>
                            <td className="px-4 py-2.5 text-xs text-slate-700 align-top whitespace-nowrap">
                              {col.columnKey || '—'}
                            </td>
                            <td
                              className="px-4 py-2.5 font-mono text-xs text-slate-600 align-top max-w-[200px]"
                              title={col.columnDefault ?? undefined}
                            >
                              {formatSchemaDefault(col.columnDefault)}
                            </td>
                            <td className="px-4 py-2.5 text-xs text-slate-600 align-top whitespace-nowrap">
                              {col.extra || '—'}
                            </td>
                            <td
                              className="px-4 py-2.5 text-xs text-slate-500 align-top max-w-[180px] truncate"
                              title={col.columnComment || undefined}
                            >
                              {col.columnComment || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
            </div>
          </div>
        </div>
      )}
    </motion.div>
  );
}

const SOURCE_COLUMN_DRAG_TYPE = 'application/x-datbridge-source-column';

type MappingStepProps = {
  sourceA: ConnectionFormState;
  destB: ConnectionFormState;
  selectedSourceTables: Set<string>;
  selectedTargetTables: Set<string>;
  onMappingSnapshotChange: (snap: MappingPlan) => void;
  mappingQueue: QueuedMappingPlan[];
  onAddToQueue: (plan: MappingPlan) => void;
  onMoveQueueItem: (id: string, dir: -1 | 1) => void;
  onRemoveFromQueue: (id: string) => void;
};

function MappingStep({
  sourceA,
  destB,
  selectedSourceTables,
  selectedTargetTables,
  onMappingSnapshotChange,
  mappingQueue,
  onAddToQueue,
  onMoveQueueItem,
  onRemoveFromQueue,
}: MappingStepProps) {
  const sourceOptions = useMemo(() => [...selectedSourceTables], [selectedSourceTables]);
  const targetOptions = useMemo(() => [...selectedTargetTables], [selectedTargetTables]);

  const [pickSource, setPickSource] = useState('');
  const [pickTarget, setPickTarget] = useState('');

  useEffect(() => {
    if (sourceOptions.length === 0) {
      setPickSource('');
      return;
    }
    setPickSource((p) => (p && sourceOptions.includes(p) ? p : sourceOptions[0]));
  }, [sourceOptions]);

  useEffect(() => {
    if (targetOptions.length === 0) {
      setPickTarget('');
      return;
    }
    setPickTarget((p) => (p && targetOptions.includes(p) ? p : targetOptions[0]));
  }, [targetOptions]);

  const sourceTableName = pickSource || null;
  const targetTableName = pickTarget || null;

  const [srcCols, setSrcCols] = useState<MysqlColumnSchema[]>([]);
  const [tgtCols, setTgtCols] = useState<MysqlColumnSchema[]>([]);
  const [colsLoading, setColsLoading] = useState(false);
  const [colsErr, setColsErr] = useState<string | null>(null);
  const [targetBindings, setTargetBindings] = useState<Record<string, ColumnBinding>>({});
  const [fixedDraft, setFixedDraft] = useState<Record<string, string>>({});
  const [requireSourceNonEmpty, setRequireSourceNonEmpty] = useState<string>('');
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);
  const [targetFks, setTargetFks] = useState<MysqlForeignKeyRow[]>([]);
  const [mappingSuggestions, setMappingSuggestions] = useState<MappingSuggestion[]>([]);
  const [acceptedSuggestions, setAcceptedSuggestions] = useState<Set<string>>(new Set());
  const [rejectedSuggestions, setRejectedSuggestions] = useState<Set<string>>(new Set());
  const [mappingLearningEnabled, setMappingLearningEnabled] = useState(false);
  // Incremented after a learned decision is saved so approvedMappings re-reads storage.
  const [learningRevision, setLearningRevision] = useState(0);
  const learningScope = sourceTableName && targetTableName
    ? mappingLearningScope(
        {engine: sourceA.engine, host: sourceA.host, database: sourceA.dbName, table: sourceTableName},
        {engine: destB.engine, host: destB.host, database: destB.dbName, table: targetTableName},
      )
    : null;
  const approvedMappings = useMemo(
    () => (learningScope && learningRevision >= 0 ? loadApprovedMappings(learningScope) : []),
    [learningScope, learningRevision],
  );

  useEffect(() => {
    if (!targetTableName) {
      setTargetFks([]);
      return;
    }
    let cancelled = false;
    fetchMysqlForeignKeys(destB, targetTableName).then((r) => {
      if (cancelled) return;
      setTargetFks(r.ok ? r.foreignKeys : []);
    });
    return () => {
      cancelled = true;
    };
  }, [destB, targetTableName]);

  useEffect(() => {
    if (srcCols.length === 0 || tgtCols.length === 0) {
      setMappingSuggestions([]);
      setAcceptedSuggestions(new Set());
      setRejectedSuggestions(new Set());
      setMappingLearningEnabled(false);
      return;
    }
    setMappingSuggestions(suggestMappings(
      srcCols,
      tgtCols,
      targetFks,
      mappingLearningEnabled ? approvedMappings : [],
    ));
    setAcceptedSuggestions(new Set());
    setRejectedSuggestions(new Set());
  }, [approvedMappings, mappingLearningEnabled, srcCols, tgtCols, targetFks]);

  useEffect(() => {
    if (!sourceTableName || !targetTableName) {
      setSrcCols([]);
      setTgtCols([]);
      setTargetBindings({});
      setFixedDraft({});
      setRequireSourceNonEmpty('');
      setMappingSuggestions([]);
      setAcceptedSuggestions(new Set());
      setRejectedSuggestions(new Set());
      return;
    }
    let cancelled = false;
    setColsLoading(true);
    setColsErr(null);
    Promise.all([
      fetchMysqlTableSchema(sourceA, sourceTableName),
      fetchMysqlTableSchema(destB, targetTableName),
    ]).then(([src, tgt]) => {
      if (cancelled) return;
      setColsLoading(false);
      if (src.ok === false && tgt.ok === false) {
        setColsErr(`${src.message} · ${tgt.message}`);
        setSrcCols([]);
        setTgtCols([]);
      } else if (src.ok === false) {
        setColsErr(src.message);
        setSrcCols([]);
        setTgtCols(tgt.ok ? tgt.columns : []);
      } else if (tgt.ok === false) {
        setColsErr(tgt.message);
        setSrcCols(src.columns);
        setTgtCols([]);
      } else {
        setColsErr(null);
        setSrcCols(src.columns);
        setTgtCols(tgt.columns);
        setMappingSuggestions(suggestMappings(src.columns, tgt.columns, targetFks));
      }
      setTargetBindings({});
      setFixedDraft({});
      setRequireSourceNonEmpty('');
    });
    return () => {
      cancelled = true;
    };
  }, [sourceA, destB, sourceTableName, targetTableName]);

  const sourceByName = useMemo(() => {
    const m = new Map<string, MysqlColumnSchema>();
    for (const c of srcCols) m.set(c.columnName, c);
    return m;
  }, [srcCols]);

  const mappedSources = useMemo(() => {
    const s = new Set<string>();
    for (const b of Object.values(targetBindings) as ColumnBinding[]) {
      if (b.kind === 'source') s.add(b.sourceColumn);
    }
    return s;
  }, [targetBindings]);
  const mappedCount = Object.keys(targetBindings).length;
  const unmappedTargetCount = tgtCols.length - mappedCount;
  const schemaDiff = useMemo(
    () => diffSchemas(srcCols, tgtCols),
    [srcCols, tgtCols],
  );

  const acceptSuggestion = (suggestion: MappingSuggestion) => {
    setTargetBindings((bindings) => ({
      ...bindings,
      [suggestion.targetColumn]: {kind: 'source', sourceColumn: suggestion.sourceColumn},
    }));
    setAcceptedSuggestions((accepted) => new Set([...accepted, suggestion.targetColumn]));
    setRejectedSuggestions((rejected) => {
      const next = new Set(rejected);
      next.delete(suggestion.targetColumn);
      return next;
    });
    if (mappingLearningEnabled && learningScope) {
      saveApprovedMapping(learningScope, suggestion);
      setLearningRevision((revision) => revision + 1);
    }
  };

  const rejectAllSuggestions = () => {
    setTargetBindings((bindings) => {
      const next = {...bindings};
      for (const suggestion of mappingSuggestions) {
        const binding = next[suggestion.targetColumn];
        if (binding?.kind === 'source' && binding.sourceColumn === suggestion.sourceColumn) {
          delete next[suggestion.targetColumn];
        }
      }
      return next;
    });
    setRejectedSuggestions(new Set(mappingSuggestions.map((suggestion) => suggestion.targetColumn)));
  };

  const rejectSuggestion = (suggestion: MappingSuggestion) => {
    setTargetBindings((bindings) => {
      const next = {...bindings};
      const binding = next[suggestion.targetColumn];
      if (binding?.kind === 'source' && binding.sourceColumn === suggestion.sourceColumn) {
        delete next[suggestion.targetColumn];
      }
      return next;
    });
    setRejectedSuggestions((rejected) => new Set([...rejected, suggestion.targetColumn]));
  };

  const acceptAllSuggestions = () => {
    setTargetBindings((bindings) => {
      const next = {...bindings};
      for (const suggestion of mappingSuggestions) {
        if (rejectedSuggestions.has(suggestion.targetColumn)) continue;
        next[suggestion.targetColumn] = {
          kind: 'source',
          sourceColumn: suggestion.sourceColumn,
        };
      }
      return next;
    });
    setAcceptedSuggestions(
      new Set(mappingSuggestions
        .map((suggestion) => suggestion.targetColumn)
        .filter((column) => !rejectedSuggestions.has(column))),
    );
    if (mappingLearningEnabled && learningScope) {
      for (const suggestion of mappingSuggestions) {
        if (!rejectedSuggestions.has(suggestion.targetColumn)) {
          saveApprovedMapping(learningScope, suggestion);
        }
      }
      setLearningRevision((revision) => revision + 1);
    }
  };

  const autoSuggest = () => {
    setMappingSuggestions(suggestMappings(srcCols, tgtCols, targetFks));
    setAcceptedSuggestions(new Set());
    setRejectedSuggestions(new Set());
  };

  const onDragStartSource = (e: React.DragEvent, columnName: string) => {
    e.dataTransfer.setData(SOURCE_COLUMN_DRAG_TYPE, columnName);
    e.dataTransfer.setData('text/plain', columnName);
    e.dataTransfer.effectAllowed = 'copy';
  };

  const onDropTarget = (targetCol: string, e: React.DragEvent) => {
    e.preventDefault();
    setDragOverTarget(null);
    const sourceCol =
      e.dataTransfer.getData(SOURCE_COLUMN_DRAG_TYPE) ||
      e.dataTransfer.getData('text/plain');
    if (!sourceCol || !sourceByName.has(sourceCol)) return;
    setTargetBindings((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(next)) {
        const b = next[k];
        if (b.kind === 'source' && b.sourceColumn === sourceCol) delete next[k];
      }
      next[targetCol] = { kind: 'source', sourceColumn: sourceCol };
      return next;
    });
    setFixedDraft((d) => {
      const next = { ...d };
      delete next[targetCol];
      return next;
    });
  };

  const clearMapping = (targetCol: string) => {
    setTargetBindings((prev) => {
      const next = { ...prev };
      delete next[targetCol];
      return next;
    });
    setFixedDraft((d) => {
      const next = { ...d };
      delete next[targetCol];
      return next;
    });
  };

  const applyLiteral = (targetCol: string, value: string | null) => {
    setTargetBindings((prev) => ({
      ...prev,
      [targetCol]: { kind: 'literal', value },
    }));
  };

  const applyFixedDraft = (targetCol: string) => {
    const raw = fixedDraft[targetCol];
    const s = raw !== undefined ? raw.trim() : '';
    applyLiteral(targetCol, s === '' ? null : s);
    setFixedDraft((d) => {
      const next = {...d};
      delete next[targetCol];
      return next;
    });
  };

  const fixedInputValue = (targetCol: string): string => {
    if (fixedDraft[targetCol] !== undefined) return fixedDraft[targetCol];
    const b = targetBindings[targetCol];
    if (b?.kind === 'literal') return b.value === null ? '' : b.value;
    return '';
  };

  useEffect(() => {
    onMappingSnapshotChange({
      sourceTable: pickSource,
      targetTable: pickTarget,
      columnBindings: { ...targetBindings },
      rowFilter: requireSourceNonEmpty.trim()
        ? { requireSourceNonEmpty: requireSourceNonEmpty.trim() }
        : undefined,
    });
  }, [pickSource, pickTarget, targetBindings, requireSourceNonEmpty, onMappingSnapshotChange]);

  if (sourceOptions.length === 0 || targetOptions.length === 0) {
    return (
      <motion.div
        initial={{ opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 1.02 }}
        className="space-y-6"
      >
        <h2 className="text-3xl font-extrabold tracking-tight text-slate-900">Column mapping</h2>
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-6 text-amber-900 text-sm">
          <p className="font-bold mb-2">Select tables first</p>
          <p className="text-amber-800/90">
            Go back to <strong>Table Listing</strong>, select at least one table on the source side and one on the
            target side, then open this step again.
          </p>
        </div>
      </motion.div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 1.02 }}
      className="space-y-8"
    >
      {mappingQueue.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
            Transfer queue (execution order)
          </p>
          <ol className="space-y-2">
            {mappingQueue.map((item, idx) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-100 bg-slate-50/90 px-3 py-2 text-sm"
              >
                <span className="text-slate-400 font-bold w-6 shrink-0">{idx + 1}.</span>
                <span className="font-mono text-xs min-w-0 flex-1 truncate">
                  {item.sourceTable} → {item.targetTable}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label="Move up"
                    disabled={idx === 0}
                    onClick={() => onMoveQueueItem(item.id, -1)}
                    className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-30"
                  >
                    <ChevronUp size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label="Move down"
                    disabled={idx === mappingQueue.length - 1}
                    onClick={() => onMoveQueueItem(item.id, 1)}
                    className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-30"
                  >
                    <ChevronDown size={16} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveFromQueue(item.id)}
                    className="text-[10px] font-bold uppercase text-red-600 hover:text-red-800 px-2"
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ol>
          <p className="text-xs text-slate-500">
            Put parent tables first (for example <code className="font-mono bg-slate-100 px-1 rounded">users</code> before{' '}
            <code className="font-mono bg-slate-100 px-1 rounded">shipping_details</code>) so foreign keys resolve.
          </p>
        </div>
      )}

      <div className="flex flex-col gap-4 lg:flex-row lg:justify-between lg:items-end">
        <div className="min-w-0">
          <h2 className="text-3xl font-extrabold tracking-tight text-slate-900 mb-1">
            Mapping:{' '}
            <span className="text-primary font-mono text-2xl">{sourceTableName ?? '—'}</span>
            <span className="text-slate-400 mx-2">→</span>
            <span className="text-primary font-mono text-2xl">{targetTableName ?? '—'}</span>
          </h2>
          <p className="text-slate-500 text-sm flex items-center gap-2 flex-wrap">
            <Info size={16} className="shrink-0" />
            {colsLoading ? (
              <span>Loading column definitions…</span>
            ) : (
              <span>
                Drag a source column onto a target, or set a <strong>fixed value</strong> for mandatory target-only
                fields.{' '}
                <span className="font-semibold text-slate-700">
                  {unmappedTargetCount} of {tgtCols.length} target columns still unset
                </span>
                .
              </span>
            )}
          </p>
          {(sourceOptions.length > 1 || targetOptions.length > 1) && (
            <div className="mt-3 flex flex-wrap gap-4 text-sm">
              {sourceOptions.length > 1 && (
                <label className="flex items-center gap-2 text-slate-600">
                  <span className="font-bold text-slate-500 text-xs uppercase tracking-wide">Source table</span>
                  <select
                    value={pickSource}
                    onChange={(e) => setPickSource(e.target.value)}
                    className="border border-slate-200 rounded-lg px-3 py-1.5 bg-white font-mono text-sm max-w-[220px]"
                  >
                    {sourceOptions.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {targetOptions.length > 1 && (
                <label className="flex items-center gap-2 text-slate-600">
                  <span className="font-bold text-slate-500 text-xs uppercase tracking-wide">Target table</span>
                  <select
                    value={pickTarget}
                    onChange={(e) => setPickTarget(e.target.value)}
                    className="border border-slate-200 rounded-lg px-3 py-1.5 bg-white font-mono text-sm max-w-[220px]"
                  >
                    {targetOptions.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          {!colsLoading && srcCols.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-3 text-sm">
              <label className="flex items-center gap-2 text-slate-600">
                <span className="font-bold text-slate-500 text-xs uppercase tracking-wide">
                  Insert row only if
                </span>
                <select
                  value={requireSourceNonEmpty}
                  onChange={(e) => setRequireSourceNonEmpty(e.target.value)}
                  className="border border-slate-200 rounded-lg px-3 py-1.5 bg-white font-mono text-sm max-w-[260px]"
                >
                  <option value="">(no filter)</option>
                  {srcCols.map((c) => (
                    <option key={c.columnName} value={c.columnName}>
                      {c.columnName}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-xs text-slate-500 max-w-xl">
                Use this for child tables like <strong>shipper_details</strong>: set it to
                <code className="mx-1 bg-white px-1 rounded font-mono">pickup_address</code> or
                <code className="mx-1 bg-white px-1 rounded font-mono">return_address</code> so we don’t insert empty rows.
              </p>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() =>
              onAddToQueue({
                sourceTable: pickSource,
                targetTable: pickTarget,
                columnBindings: {...targetBindings},
                rowFilter: requireSourceNonEmpty.trim()
                  ? {requireSourceNonEmpty: requireSourceNonEmpty.trim()}
                  : undefined,
              })
            }
            disabled={
              colsLoading ||
              !pickSource ||
              !pickTarget ||
              Object.keys(targetBindings).length === 0
            }
            className="flex items-center justify-center gap-2 bg-slate-800 text-white px-5 py-2.5 rounded-lg font-bold text-sm hover:bg-slate-700 transition-all active:scale-95 disabled:opacity-40"
          >
            <Plus size={18} />
            Add to transfer queue
          </button>
          <button
            type="button"
            onClick={autoSuggest}
            disabled={colsLoading || srcCols.length === 0 || tgtCols.length === 0}
            className="flex items-center justify-center gap-2 border border-primary text-primary px-5 py-2.5 rounded-lg font-bold text-sm hover:bg-slate-50 transition-all active:scale-95 disabled:opacity-40"
          >
            <RefreshCw size={18} />
            Auto-Suggest Mapping
          </button>
        </div>
      </div>

      {mappingQueue.length > 0 && (
        <p className="text-xs text-slate-600 -mt-4">
          <strong className="text-slate-800">{mappingQueue.length}</strong> job
          {mappingQueue.length === 1 ? '' : 's'} in queue — same source table can feed several target tables; order
          matters for foreign keys.
        </p>
      )}

      {colsErr && (
        <p className="text-sm text-red-700 bg-red-50 border border-red-100 rounded-lg px-4 py-3">{colsErr}</p>
      )}

      {!colsLoading && srcCols.length > 0 && tgtCols.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4" aria-label="Schema diff and mapping suggestions">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Schema diff and mapping suggestions</h3>
              <p className="text-xs text-slate-500 mt-1">
                Deterministic analysis of names, types, comments, keys, and foreign keys. Operator approval is required.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={mappingLearningEnabled}
                  onChange={(event) => setMappingLearningEnabled(event.target.checked)}
                />
                Learn approved mappings for this table pair
              </label>
              <button
                type="button"
                onClick={acceptAllSuggestions}
                disabled={mappingSuggestions.length === 0}
                className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-40"
              >
                Accept all
              </button>
              <button
                type="button"
                onClick={rejectAllSuggestions}
                disabled={mappingSuggestions.length === 0}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                Reject all
              </button>
            </div>
          </div>

          {schemaDiff.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {schemaDiff.slice(0, 12).map((item) => (
                <span
                  key={`${item.status}-${item.columnName}`}
                  className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${
                    item.status === 'removed'
                      ? 'bg-red-100 text-red-800'
                      : item.status === 'added'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-sky-100 text-sky-800'
                  }`}
                  title={item.changes.join(' · ')}
                >
                  {item.status}: {item.columnName}
                </span>
              ))}
            </div>
          )}

          {mappingSuggestions.length === 0 ? (
            <p className="text-xs text-slate-500">No confident mappings were found. Drag source columns to target fields manually.</p>
          ) : (
            <ul className="grid gap-2 md:grid-cols-2">
              {mappingSuggestions.map((suggestion) => {
                const accepted = acceptedSuggestions.has(suggestion.targetColumn);
                const rejected = rejectedSuggestions.has(suggestion.targetColumn);
                return (
                  <li
                    key={suggestion.targetColumn}
                    className={`rounded-lg border p-3 text-xs ${
                      accepted
                        ? 'border-emerald-200 bg-emerald-50/70'
                        : rejected
                          ? 'border-slate-200 bg-slate-50 opacity-70'
                          : 'border-slate-200 bg-slate-50/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-mono font-bold text-slate-900">
                        {suggestion.sourceColumn} <ArrowRight className="inline" size={12} /> {suggestion.targetColumn}
                      </p>
                      <span className="shrink-0 rounded-full bg-white px-2 py-0.5 font-bold text-primary">
                        {suggestion.confidence}% confidence
                      </span>
                    </div>
                    <p className="mt-2 text-slate-600">{suggestion.explanation.join(' · ')}</p>
                    <p className={`mt-1 font-bold ${
                      suggestion.conversionRisk === 'blocking'
                        ? 'text-red-700'
                        : suggestion.conversionRisk === 'review'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                    }`}>
                      Conversion risk: {suggestion.conversionRisk}
                    </p>
                    <div className="mt-3 flex gap-2">
                      <button
                        type="button"
                        onClick={() => acceptSuggestion(suggestion)}
                        disabled={accepted}
                        className="rounded border border-emerald-300 px-2 py-1 font-bold text-emerald-700 disabled:opacity-50"
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        onClick={() => rejectSuggestion(suggestion)}
                        disabled={rejected}
                        className="rounded border border-slate-300 px-2 py-1 font-bold text-slate-600 disabled:opacity-50"
                      >
                        Reject
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {targetFks.length > 0 && !colsLoading && targetTableName && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/90 p-4 text-sm text-sky-950 space-y-2">
          <p className="font-bold flex items-center gap-2">
            <Link2 size={16} className="shrink-0 text-sky-700" />
            Foreign keys on target &quot;{targetTableName}&quot;
          </p>
          <ul className="list-disc pl-5 space-y-1 text-sky-900 text-xs">
            {targetFks.map((fk) => {
              const isSelfRef =
                targetTableName &&
                fk.referencedTable.toLowerCase() === targetTableName.toLowerCase();
              const parentIdx = mappingQueue.findIndex(
                (q) => q.targetTable.toLowerCase() === fk.referencedTable.toLowerCase(),
              );
              return (
                <li key={`${fk.columnName}-${fk.referencedTable}`}>
                  <code className="font-mono bg-white/80 px-1 rounded">{fk.columnName}</code> →{' '}
                  <code className="font-mono bg-white/80 px-1 rounded">
                    {fk.referencedTable}.{fk.referencedColumn}
                  </code>
                  {isSelfRef ? (
                    <span className="text-slate-600 ml-1">
                      (same table — map <code className="font-mono bg-white/80 px-1 rounded">{fk.columnName}</code> from
                      source; no extra job)
                    </span>
                  ) : parentIdx >= 0 ? (
                    <span className="text-emerald-700 ml-1">
                      (referenced table is job #{parentIdx + 1} in queue — keep that job before this one)
                    </span>
                  ) : (
                    <span className="text-amber-800 ml-1">
                      — queue a job targeting &quot;{fk.referencedTable}&quot; <em>before</em> this table
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-sky-800 leading-relaxed">
            Map <code className="font-mono bg-white/80 px-1 rounded">user_id</code> (or the FK column) from the same
            source field you use as the parent key — for example drag source <code className="font-mono bg-white/80 px-1 rounded">id</code> onto{' '}
            <code className="font-mono bg-white/80 px-1 rounded">user_id</code> so each child row matches the correct parent
            row when IDs match between source and target.
          </p>
        </div>
      )}

      <div className="grid grid-cols-12 gap-6 lg:gap-8 min-h-[560px]">
        <div className="col-span-12 lg:col-span-3 space-y-4 min-h-0">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Source columns</h3>
            <span className="bg-slate-100 text-slate-500 text-[10px] px-2 py-0.5 rounded-full font-bold tabular-nums">
              {colsLoading ? '…' : srcCols.length} total
            </span>
          </div>
          <div className="space-y-2 max-h-[520px] overflow-y-auto pr-1">
            {colsLoading && (
              <div className="flex items-center gap-2 text-slate-500 text-sm py-8 justify-center">
                <RefreshCw className="animate-spin" size={18} />
                Loading…
              </div>
            )}
            {!colsLoading &&
              srcCols.map((col) => {
                const mapped = mappedSources.has(col.columnName);
                const tgt = tgtCols.find((t) => {
                  const b = targetBindings[t.columnName];
                  return b?.kind === 'source' && b.sourceColumn === col.columnName;
                });
                const matchHint =
                  targetTableName &&
                  tgtCols.find((t) => t.columnName.toLowerCase() === col.columnName.toLowerCase());
                const strongMatch = !!matchHint;
                return (
                  <div
                    key={col.columnName}
                    draggable
                    onDragStart={(e) => onDragStartSource(e, col.columnName)}
                    className={`p-3 rounded-xl border shadow-sm flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing transition-all select-none ${strongMatch && !mapped
                        ? 'border-emerald-200 bg-emerald-50/40'
                        : mapped
                          ? 'border-slate-200 bg-slate-50/80'
                          : 'border-slate-200 bg-white hover:border-primary/30'
                      }`}
                  >
                    <div className="min-w-0">
                      <p className={`text-sm font-bold truncate ${mapped ? 'text-slate-600' : 'text-slate-900'}`}>
                        {col.columnName}
                      </p>
                      <p className="text-[10px] font-mono text-slate-500 truncate">{col.columnType}</p>
                      {mapped && tgt && (
                        <p className="text-[9px] font-bold text-primary mt-1">→ {tgt.columnName}</p>
                      )}
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      {strongMatch && !mapped && (
                        <span className="text-[8px] font-black bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded">
                          name match
                        </span>
                      )}
                      {mapped && <CheckCircle2 size={14} className="text-emerald-500" />}
                      <GripVertical size={16} className="text-slate-300" />
                    </div>
                  </div>
                );
              })}
          </div>
        </div>

        <div className="col-span-12 lg:col-span-6 bg-slate-50 rounded-2xl border-2 border-dashed border-slate-200 relative overflow-hidden flex flex-col p-6 min-h-[280px] lg:min-h-0">
          <div
            className="absolute inset-0 opacity-[0.06] pointer-events-none"
            style={{
              backgroundImage: 'radial-gradient(#00488d 1px, transparent 1px)',
              backgroundSize: '24px 24px',
            }}
          />
          <div className="relative z-10 flex flex-col flex-1 min-h-0">
            <p className="text-center text-xs font-bold text-slate-500 uppercase tracking-widest mb-4">
              Active mappings
            </p>
            {mappedCount === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center px-4">
                <Link2 className="text-slate-300 mb-3" size={36} />
                <p className="text-sm text-slate-500 font-medium">No mappings yet</p>
                <p className="text-xs text-slate-400 mt-1 max-w-xs">
                  Drag a source column to a target, or type a fixed value on the right.
                </p>
              </div>
            ) : (
              <ul className="space-y-2 overflow-y-auto flex-1 pr-1 max-h-[420px]">
                {(Object.entries(targetBindings) as [string, ColumnBinding][]).map(([targetCol, b]) => (
                  <li
                    key={targetCol}
                    className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-4 py-3 text-sm shadow-sm"
                  >
                    <span className="font-mono text-xs text-slate-600 truncate min-w-0">
                      {b.kind === 'source' ? (
                        b.sourceColumn
                      ) : b.value === null ? (
                        <em className="text-amber-700">NULL</em>
                      ) : (
                        <span className="text-violet-700">&quot;{b.value}&quot;</span>
                      )}
                    </span>
                    <ArrowRight size={14} className="text-primary shrink-0" />
                    <span className="font-mono text-xs font-bold text-slate-900 truncate">{targetCol}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 pt-4 border-t border-slate-200 flex items-center justify-center gap-2 text-[10px] font-bold text-slate-400 uppercase tracking-widest">
              <MousePointer2 size={14} />
              Drop targets on the right
            </div>
          </div>
        </div>

        <div className="col-span-12 lg:col-span-3 space-y-4 min-h-0">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Destination targets</h3>
            <span className="bg-primary/10 text-primary text-[10px] px-2 py-0.5 rounded-full font-bold tabular-nums">
              {colsLoading ? '…' : tgtCols.length} targets
            </span>
          </div>
          <div className="space-y-2 max-h-[520px] overflow-y-auto pr-1">
            {colsLoading && (
              <div className="flex items-center gap-2 text-slate-500 text-sm py-8 justify-center">
                <RefreshCw className="animate-spin" size={18} />
                Loading…
              </div>
            )}
            {!colsLoading &&
              tgtCols.map((tcol) => {
                const b = targetBindings[tcol.columnName];
                const hasBinding = Boolean(b);
                const isSource = b?.kind === 'source';
                const isLiteral = b?.kind === 'literal';
                const isOver = dragOverTarget === tcol.columnName;
                return (
                  <div
                    key={tcol.columnName}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'copy';
                      setDragOverTarget(tcol.columnName);
                    }}
                    onDragLeave={() => setDragOverTarget((d) => (d === tcol.columnName ? null : d))}
                    onDrop={(e) => onDropTarget(tcol.columnName, e)}
                    className={`rounded-xl border-2 transition-all ${
                      hasBinding
                        ? 'bg-primary/5 border-primary/35 p-3'
                        : `border-dashed ${isOver ? 'border-primary bg-primary/5' : 'border-slate-200 bg-white hover:border-primary/50'} p-3`
                    }`}
                  >
                    <div className="flex items-center justify-between w-full gap-2 mb-1">
                      <p className="text-sm font-bold text-slate-900 truncate">{tcol.columnName}</p>
                      {hasBinding ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <Link2 size={14} className="text-primary" />
                          <button
                            type="button"
                            onClick={() => clearMapping(tcol.columnName)}
                            className="text-[10px] font-bold text-slate-400 hover:text-red-600 uppercase px-1"
                            aria-label={`Clear mapping for ${tcol.columnName}`}
                          >
                            Clear
                          </button>
                        </div>
                      ) : null}
                    </div>
                    <p className="text-[10px] font-mono text-slate-500 w-full text-left mb-2">{tcol.columnType}</p>
                    {isSource ? (
                      <div className="bg-white rounded-lg p-2 border border-primary/15 shadow-sm flex items-center gap-2 w-full mb-2">
                        <ChevronRight size={12} className="text-primary shrink-0" />
                        <span className="text-[10px] font-bold text-slate-700 truncate">
                          from source: <span className="font-mono">{b.sourceColumn}</span>
                        </span>
                      </div>
                    ) : isLiteral ? (
                      <div className="bg-violet-50 rounded-lg p-2 border border-violet-100 shadow-sm w-full mb-2">
                        <p className="text-[10px] font-bold text-violet-900">
                          fixed value:{' '}
                          {b.value === null ? (
                            <span className="font-mono text-amber-800">SQL NULL</span>
                          ) : (
                            <span className="font-mono">&quot;{b.value}&quot;</span>
                          )}
                        </p>
                      </div>
                    ) : (
                      <p className="text-[9px] font-black text-slate-300 uppercase tracking-widest mb-2">
                        Drop source or set fixed value below
                      </p>
                    )}
                    <div className="w-full space-y-1.5 pt-1 border-t border-slate-200/80">
                      <p className="text-[9px] font-bold text-slate-500 uppercase tracking-wide">
                        Custom value (same for every row)
                      </p>
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          className="flex-1 min-w-0 text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white"
                          placeholder="Empty + Apply = SQL NULL"
                          value={fixedInputValue(tcol.columnName)}
                          onChange={(e) =>
                            setFixedDraft((d) => ({ ...d, [tcol.columnName]: e.target.value }))
                          }
                        />
                        <button
                          type="button"
                          onClick={() => applyFixedDraft(tcol.columnName)}
                          className="shrink-0 text-[10px] font-bold uppercase bg-slate-800 text-white px-2 py-1.5 rounded-lg hover:bg-slate-700"
                        >
                          Apply
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      </div>
    </motion.div>
  );
}

type TransferStepProps = {
  sourceA: ConnectionFormState;
  destB: ConnectionFormState;
  mappingSnapshot: MappingPlan;
  mappingQueue: QueuedMappingPlan[];
  onRemoveFromQueue: (id: string) => void;
  onMoveQueueItem: (id: string, dir: -1 | 1) => void;
  selectedSourceTables: Set<string>;
  selectedTargetTables: Set<string>;
};

function TransferStep({
  sourceA,
  destB,
  mappingSnapshot,
  mappingQueue,
  onRemoveFromQueue,
  onMoveQueueItem,
  selectedSourceTables,
  selectedTargetTables,
}: TransferStepProps) {
  type RunPhase = 'idle' | 'running' | 'paused' | 'awaiting-approval' | 'completed' | 'cancelled' | 'failed';
  const [phase, setPhase] = useState<RunPhase>('idle');
  const [progress, setProgress] = useState(0);
  const [logs, setLogs] = useState<string[]>([]);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [lastResults, setLastResults] = useState<MappedTransferJobResult[] | null>(null);
  const [skipDuplicateKeys, setSkipDuplicateKeys] = useState(false);
  const [verificationPolicy, setVerificationPolicy] = useState<VerificationPolicy>({
    enabled: true,
    mode: 'advisory',
    sampleComparison: false,
    sampleSize: 25,
    checksumValidation: true,
    foreignKeyValidation: true,
    keyCoverageValidation: true,
  });
  const [verificationPending, setVerificationPending] = useState(false);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [approvedMismatchFingerprint, setApprovedMismatchFingerprint] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(() => window.localStorage.getItem('databridge-active-job'));
  const [jobStatus, setJobStatus] = useState<MigrationJobStatus | null>(null);
  const [controlPending, setControlPending] = useState(false);
  const [pollVersion, setPollVersion] = useState(0);
  const [preflightReport, setPreflightReport] = useState<PreflightReport | null>(null);
  const [preflightScope, setPreflightScope] = useState<'plan' | 'saved-job'>('plan');
  const [preflightFingerprint, setPreflightFingerprint] = useState<string | null>(null);
  const [preflightPending, setPreflightPending] = useState(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [approvedPreflightFingerprint, setApprovedPreflightFingerprint] = useState<string | null>(null);
  const [approveSavedJobFindings, setApproveSavedJobFindings] = useState(false);

  const transferJobs = useMemo((): MappingPlan[] => {
    if (mappingQueue.length > 0) {
      return mappingQueue.map(({id: _id, ...rest}) => rest);
    }
    const {sourceTable, targetTable, columnBindings} = mappingSnapshot;
    if (sourceTable && targetTable && Object.keys(columnBindings).length > 0) {
      return [{sourceTable, targetTable, columnBindings}];
    }
    return [];
  }, [mappingQueue, mappingSnapshot]);

  const totalMappedLinks = useMemo(
    () => transferJobs.reduce((n, j) => n + Object.keys(j.columnBindings).length, 0),
    [transferJobs],
  );

  const canRun = transferJobs.length > 0;
  const currentPreflightFingerprint = JSON.stringify({
    source: {engine: sourceA.engine, host: sourceA.host, port: sourceA.port, user: sourceA.user, database: sourceA.dbName},
    destination: {engine: destB.engine, host: destB.host, port: destB.port, user: destB.user, database: destB.dbName},
    jobs: transferJobs,
    onDuplicate: skipDuplicateKeys ? 'ignore' : 'error',
  });
  const planPreflightIsCurrent =
    preflightScope === 'plan' &&
    preflightReport !== null &&
    preflightFingerprint === currentPreflightFingerprint;
  const hasPlanBlockers = planPreflightIsCurrent && preflightReport.summary.blocking > 0;
  const planBlockersApproved =
    hasPlanBlockers &&
    approvedPreflightFingerprint === preflightReport?.blockingFingerprint;

  const runPreflight = useCallback(async () => {
    if (!canRun || preflightPending) return;
    setPreflightPending(true);
    setPreflightError(null);
    setPreflightReport(null);
    setPreflightFingerprint(null);
    setPreflightScope('plan');
    setApprovedPreflightFingerprint(null);
    const result = await postPreflight(sourceA, destB, transferJobs, skipDuplicateKeys ? 'ignore' : 'error');
    setPreflightPending(false);
    if (result.ok === false) {
      setPreflightError(result.message);
      return;
    }
    setPreflightReport(result.report);
    setPreflightFingerprint(currentPreflightFingerprint);
  }, [canRun, currentPreflightFingerprint, destB, preflightPending, skipDuplicateKeys, sourceA, transferJobs]);

  const appendLog = useCallback((level: string, msg: string) => {
    const t = new Date().toLocaleTimeString();
    setLogs((prev) => [...prev, `[${t}] ${level}: ${msg}`]);
  }, []);

  useEffect(() => {
    if (!jobId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const response = await apiFetch(`/api/migration-jobs/${jobId}`);
        const data = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          message?: string;
          job?: MigrationJobStatus;
        };
        if (response.status === 404) {
          window.localStorage.removeItem('databridge-active-job');
          setJobId(null);
          setJobStatus(null);
          setPhase('idle');
          setErrorDetail(data.message ?? 'The saved migration job no longer exists.');
          return;
        }
        if (!response.ok || !data.ok || !data.job) {
          throw new Error(data.message ?? 'Could not load migration job status.');
        }
        if (!active) return;
        const status = data.job;
        setJobStatus(status);
        setProgress(
          status.totalRows > 0
            ? Math.min(100, (status.processedRows / status.totalRows) * 100)
            : status.state === 'Completed' || status.state === 'AwaitingApproval'
              ? 100
              : 0,
        );
        setLastResults(status.results);
        if (
          status.state === 'Running' ||
          status.state === 'Queued' ||
          status.state === 'Validating' ||
          status.state === 'Ready' ||
          status.state === 'Verifying'
        ) {
          setPhase('running');
          timer = setTimeout(() => void poll(), 1000);
        } else if (status.state === 'AwaitingApproval') {
          setPhase('awaiting-approval');
        } else if (status.state === 'Paused') {
          setPhase('paused');
        } else if (status.state === 'Completed') {
          setPhase('completed');
        } else if (status.state === 'Cancelled') {
          setPhase('cancelled');
        } else if (status.state === 'Failed') {
          setPhase('failed');
          setErrorDetail(status.error ?? 'Migration job failed.');
        }
      } catch (error) {
        if (!active) return;
        setErrorDetail(error instanceof Error ? error.message : 'Could not load migration job status.');
        timer = setTimeout(() => void poll(), 3000);
      }
    };
    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [jobId, pollVersion]);

  const startMappedTransfer = useCallback(async () => {
    if (!canRun) return;
    if (!planPreflightIsCurrent || (hasPlanBlockers && !planBlockersApproved)) return;
    setJobId(null);
    window.localStorage.removeItem('databridge-active-job');
    setLogs([]);
    setProgress(0);
    setPhase('idle');
    setErrorDetail(null);
    setLastResults(null);
    setJobStatus(null);

    appendLog(
      'INFO',
      `${transferJobs.length} job(s): ${sourceA.host}:${sourceA.port}/${sourceA.dbName} → ${destB.host}:${destB.port}/${destB.dbName}`,
    );
    transferJobs.forEach((job, i) => {
      appendLog(
        'INFO',
        `Job ${i + 1}: ${job.sourceTable} → ${job.targetTable} (${Object.keys(job.columnBindings).length} field(s))`,
      );
    });
    if (skipDuplicateKeys) {
      appendLog(
        'INFO',
        'Duplicate keys: using INSERT IGNORE — source rows that violate a UNIQUE index on the target are skipped.',
      );
    }

    setControlPending(true);
    setVerificationError(null);
    setApprovedMismatchFingerprint(null);
    const out = await postMappedTransfer(sourceA, destB, transferJobs, {
      onDuplicate: skipDuplicateKeys ? 'ignore' : 'error',
      allowBlockingFindings: planBlockersApproved,
      approvedBlockingFingerprint: planBlockersApproved ? preflightReport?.blockingFingerprint : undefined,
      verificationPolicy,
    });
    setControlPending(false);

    if (out.ok === false) {
      setProgress(0);
      if (out.preflight) {
        setPhase('idle');
        setPreflightReport(out.preflight);
        setPreflightScope('plan');
        setPreflightFingerprint(currentPreflightFingerprint);
        setApprovedPreflightFingerprint(null);
      } else {
        setPhase('failed');
        setErrorDetail(out.message);
      }
      appendLog('ERROR', out.message);
      return;
    }

    setJobId(out.jobId);
    setPhase('running');
    window.localStorage.setItem('databridge-active-job', out.jobId);
    appendLog('INFO', `Migration job ${out.jobId} queued on the server.`);
  }, [
    appendLog,
    canRun,
    currentPreflightFingerprint,
    destB,
    hasPlanBlockers,
    planBlockersApproved,
    planPreflightIsCurrent,
    preflightReport,
    skipDuplicateKeys,
    sourceA,
    transferJobs,
    verificationPolicy,
  ]);

  const runPostTransferVerification = async () => {
    if (!jobId || verificationPending) return;
    setVerificationPending(true);
    setVerificationError(null);
    setApprovedMismatchFingerprint(null);
    const result = await postVerifyJob(jobId);
    setVerificationPending(false);
    if (result.ok === false) {
      setVerificationError(result.message);
      appendLog('ERROR', result.message);
      return;
    }
    setJobStatus(result.job);
    if (result.job.state === 'AwaitingApproval') setPhase('awaiting-approval');
    else if (result.job.state === 'Completed') setPhase('completed');
    else if (result.job.state === 'Failed') {
      setPhase('failed');
      setErrorDetail(result.job.error ?? 'Verification blocked completion.');
    }
    appendLog('INFO', `Post-transfer verification completed (${result.job.verification?.status ?? 'done'}).`);
  };

  const approveVerificationDrift = async () => {
    const fingerprint = jobStatus?.verification?.mismatchFingerprint;
    if (!jobId || !fingerprint || approvedMismatchFingerprint !== fingerprint || verificationPending) return;
    setVerificationPending(true);
    setVerificationError(null);
    const result = await postApproveVerification(jobId, fingerprint);
    setVerificationPending(false);
    if (result.ok === false) {
      setVerificationError(result.message);
      appendLog('ERROR', result.message);
      return;
    }
    setJobStatus(result.job);
    setPhase('completed');
    setErrorDetail(null);
    appendLog('SUCCESS', `Verification drift approved and migration job ${jobId} marked Completed.`);
  };

  const controlJob = async (action: 'pause' | 'cancel' | 'resume', allowBlockingFindings = false) => {
    if (!jobId) return;
    setControlPending(true);
    setPreflightError(null);
    const result = await postMigrationJobAction(jobId, action, {
      onDuplicate: skipDuplicateKeys ? 'ignore' : 'error',
      allowBlockingFindings,
      approvedBlockingFingerprint: allowBlockingFindings ? preflightReport?.blockingFingerprint : undefined,
    });
    setControlPending(false);
    if ('message' in result) {
      setErrorDetail(result.message);
      if (result.preflight) {
        setPreflightReport(result.preflight);
        setPreflightScope('saved-job');
        setPreflightFingerprint(null);
        setApproveSavedJobFindings(false);
        setPreflightError(result.message);
      }
      appendLog('ERROR', result.message);
      return;
    }
    if (action === 'resume') {
      setErrorDetail(null);
      setApproveSavedJobFindings(false);
      setPhase('running');
      setProgress(jobStatus && jobStatus.totalRows > 0 ? (jobStatus.processedRows / jobStatus.totalRows) * 100 : 0);
    }
    setPollVersion((version) => version + 1);
    appendLog('INFO', `Server accepted ${action} for migration job ${jobId}.`);
  };

  const statusLabel =
    phase === 'idle'
      ? 'Ready'
      : phase === 'running'
        ? jobStatus?.state === 'Verifying'
          ? 'Verifying data quality…'
          : jobStatus?.pauseRequested
            ? 'Pausing…'
            : jobStatus?.cancelRequested
              ? 'Cancelling…'
              : 'Transferring…'
        : phase === 'awaiting-approval'
          ? 'Awaiting verification approval'
          : phase === 'paused'
            ? 'Paused'
            : phase === 'completed'
              ? 'Completed'
              : phase === 'failed'
                ? 'Failed'
                : 'Cancelled';

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -20 }}
      className="space-y-8"
    >
      {phase === 'completed' && lastResults && (
        <motion.div
          initial={{ x: 80, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          className="fixed top-24 right-8 z-50 bg-white shadow-xl border-l-4 border-emerald-500 p-4 rounded-lg flex items-center gap-3 min-w-[300px] max-w-sm"
        >
          <CheckCircle2 className="text-emerald-500 shrink-0" size={22} />
          <div>
            <p className="text-sm font-bold text-slate-900">Transfer finished</p>
            <p className="text-xs text-slate-500">
              {lastResults
                .map((r) => {
                  const s =
                    (r.skippedRows ?? 0) > 0
                      ? `${r.insertedRows} in, ${r.skippedRows} skipped dupes → ${r.targetTable}`
                      : `${r.insertedRows} row(s) → ${r.targetTable}`;
                  return s;
                })
                .join(' · ')}
            </p>
          </div>
        </motion.div>
      )}

      {phase === 'failed' && errorDetail && (
        <motion.div
          initial={{ x: 80, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          className="fixed top-24 right-8 z-50 bg-white shadow-xl border-l-4 border-red-500 p-4 rounded-lg flex items-start gap-3 min-w-[300px] max-w-md"
        >
          <XCircle className="text-red-500 shrink-0 mt-0.5" size={22} />
          <div>
            <p className="text-sm font-bold text-slate-900">Transfer failed</p>
            <p className="text-xs text-slate-600 mt-1 break-words">{errorDetail}</p>
          </div>
        </motion.div>
      )}

      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-3xl font-extrabold tracking-tight text-slate-900">Mapped data transfer</h2>
          <span className="text-[10px] font-bold uppercase bg-slate-100 text-slate-600 px-2 py-1 rounded">
            MySQL → MySQL
          </span>
        </div>
        <p className="text-slate-500 text-sm max-w-3xl">
          Rows are read from each <strong>source</strong> table and inserted into the matching <strong>target</strong>{' '}
          table using your column maps. If you added jobs to the queue on the mapping step, every queued job runs in
          order; otherwise the current single mapping is used.
        </p>
      </header>

      {!canRun && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-5 text-amber-950 text-sm">
          <p className="font-bold flex items-center gap-2">
            <AlertTriangle size={18} className="shrink-0" />
            Nothing to transfer yet
          </p>
          <p className="mt-2 text-amber-900/90">
            Map columns on the <strong>Column Mapping</strong> step, then either click <strong>Add to transfer queue</strong>{' '}
            (for multiple targets) or go to Transfer — the current map is used automatically when the queue is empty.
          </p>
        </div>
      )}

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 space-y-4">
        <h3 className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
          Transfer jobs ({transferJobs.length})
        </h3>
        {mappingQueue.length > 0 && (
          <p className="text-xs text-slate-500">
            For <strong>users → shipper_details</strong> with pickup/return addresses, add <strong>two jobs</strong> targeting
            <code className="mx-1 bg-slate-100 px-1 rounded font-mono">shipper_details</code>:
            one with filter <code className="mx-1 bg-slate-100 px-1 rounded font-mono">pickup_address</code>, one with filter
            <code className="mx-1 bg-slate-100 px-1 rounded font-mono">return_address</code>, and map
            <code className="mx-1 bg-slate-100 px-1 rounded font-mono">user_id</code> from source <code className="mx-1 bg-slate-100 px-1 rounded font-mono">id</code>.
          </p>
        )}
        {mappingQueue.length > 0 ? (
          <ul className="space-y-2 text-sm">
            {mappingQueue.map((q, idx) => (
              <li
                key={q.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/80 px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0 font-mono text-xs">
                  <span className="text-slate-500 font-sans font-bold">#{idx + 1}</span>
                  <span className="truncate">{sourceA.dbName}.{q.sourceTable}</span>
                  <ArrowRight className="text-primary shrink-0" size={14} />
                  <span className="truncate text-emerald-800">{destB.dbName}.{q.targetTable}</span>
                  <span className="text-slate-500 font-sans">
                    ({Object.keys(q.columnBindings).length} field
                    {Object.keys(q.columnBindings).length === 1 ? '' : 's'})
                  </span>
                  {q.rowFilter?.requireSourceNonEmpty ? (
                    <span className="text-[10px] font-bold uppercase text-slate-500 bg-white/80 border border-slate-200 px-2 py-0.5 rounded">
                      if {q.rowFilter.requireSourceNonEmpty} not empty
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label="Move job up"
                    disabled={phase === 'running' || controlPending || preflightPending || idx === 0}
                    onClick={() => onMoveQueueItem(q.id, -1)}
                    className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-30"
                  >
                    <ChevronUp size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label="Move job down"
                    disabled={phase === 'running' || controlPending || preflightPending || idx === mappingQueue.length - 1}
                    onClick={() => onMoveQueueItem(q.id, 1)}
                    className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-30"
                  >
                    <ChevronDown size={16} />
                  </button>
                  <button
                    type="button"
                    disabled={phase === 'running' || controlPending || preflightPending}
                    onClick={() => onRemoveFromQueue(q.id)}
                    className="text-[10px] font-bold uppercase text-red-600 hover:text-red-800 disabled:opacity-40 px-1"
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-mono text-xs bg-slate-100 px-2 py-1 rounded border border-slate-200 truncate max-w-full">
              {sourceA.dbName}.{mappingSnapshot.sourceTable || '—'}
            </span>
            <ArrowRight className="text-primary shrink-0" size={18} />
            <span className="font-mono text-xs bg-emerald-50 px-2 py-1 rounded border border-emerald-100 truncate max-w-full">
              {destB.dbName}.{mappingSnapshot.targetTable || '—'}
            </span>
            <span className="text-xs text-slate-500">(current mapping — queue is empty)</span>
          </div>
        )}
        <div className="flex flex-wrap gap-2 text-[11px] text-slate-500 pt-1">
          <span className="bg-slate-50 px-2 py-1 rounded">
            Source tables selected: <strong className="text-slate-800">{selectedSourceTables.size}</strong>
          </span>
          <span className="bg-slate-50 px-2 py-1 rounded">
            Target tables selected: <strong className="text-slate-800">{selectedTargetTables.size}</strong>
          </span>
        </div>
        <p className="text-xs text-slate-500">
          Connection: <span className="font-mono">{sourceA.host}:{sourceA.port}</span> →{' '}
          <span className="font-mono">{destB.host}:{destB.port}</span>
        </p>
      </div>

      {preflightError && <p role="alert" className="text-sm text-red-700">{preflightError}</p>}
      {preflightReport && preflightScope === 'plan' && !planPreflightIsCurrent && (
        <p className="text-xs text-amber-800">The plan or duplicate policy changed. Run preflight again before starting.</p>
      )}

      {preflightReport && (
        <section
          aria-labelledby="preflight-report-title"
          className={`rounded-xl border p-5 space-y-4 ${
            preflightReport.summary.blocking > 0
              ? 'border-red-200 bg-red-50/70'
              : preflightReport.summary.warning > 0
                ? 'border-amber-200 bg-amber-50/70'
                : 'border-emerald-200 bg-emerald-50/60'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 id="preflight-report-title" className="text-lg font-bold text-slate-900">
                {preflightScope === 'saved-job' ? 'Saved job preflight' : 'Preflight report'}
              </h3>
              <p className="mt-1 text-xs text-slate-600">
                Read-only review · {new Date(preflightReport.generatedAt).toLocaleString()}
                {!preflightReport.readOnly && ' · Read-only status unavailable'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2 text-xs font-bold">
              <span className="rounded-full bg-red-100 px-3 py-1 text-red-800">{preflightReport.summary.blocking} blocking</span>
              <span className="rounded-full bg-amber-100 px-3 py-1 text-amber-800">{preflightReport.summary.warning} warnings</span>
              <span className="rounded-full bg-slate-200 px-3 py-1 text-slate-700">{preflightReport.summary.info} info</span>
            </div>
          </div>

          <div className="grid gap-2 text-xs text-slate-700 sm:grid-cols-2 lg:grid-cols-4">
            <p>Estimated rows: <strong>{formatRowEstimate(preflightReport.estimates.rows)}</strong></p>
            <p>Estimated source size: <strong>{formatByteSize(preflightReport.estimates.sourceBytes)}</strong></p>
            <p>
              Estimated runtime:{' '}
              <strong>
                {preflightReport.estimates.runtimeSeconds === null
                  ? 'Not available yet'
                  : `${Math.ceil(preflightReport.estimates.runtimeSeconds).toLocaleString()} sec`}
              </strong>
            </p>
            <p>
              Historical throughput:{' '}
              <strong>
                {preflightReport.estimates.throughputRowsPerSecond === null
                  ? 'No history'
                  : `${preflightReport.estimates.throughputRowsPerSecond.toFixed(1)} rows/sec`}
              </strong>
            </p>
          </div>

          <div className="space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wide text-slate-600">Source and target evidence</h4>
            {preflightReport.jobs.map(({jobIndex, source, target}) => (
              <div key={`${jobIndex}-${source.table}-${target.table}`} className="rounded-lg border border-slate-200/80 bg-white/80 p-3 text-xs">
                <p className="font-bold text-slate-800">
                  Job {jobIndex + 1}: {source.database}.{source.table} → {target.database}.{target.table}
                </p>
                <p className="mt-1 text-slate-600">
                  Source {source.exists ? 'found' : 'missing'} · estimated {formatRowEstimate(source.estimatedRows)} rows ·{' '}
                  {formatByteSize(source.estimatedBytes)} · primary key {source.primaryKeyColumns.join(', ') || 'missing'}
                </p>
                <p className="text-slate-600">
                  Target {target.exists ? 'found' : 'missing'} · primary key {target.primaryKeyColumns.join(', ') || 'none'}
                </p>
              </div>
            ))}
          </div>

          {preflightReport.findings.length === 0 ? (
            <p className="text-sm font-semibold text-emerald-800">No schema or mapping findings were detected.</p>
          ) : (
            <ul className="space-y-2">
              {preflightReport.findings.map((finding) => (
                <li
                  key={finding.id}
                  className={`rounded-lg border bg-white/80 p-3 text-sm ${
                    finding.severity === 'blocking'
                      ? 'border-red-200'
                      : finding.severity === 'warning'
                        ? 'border-amber-200'
                        : 'border-slate-200'
                  }`}
                >
                  <p className="font-bold text-slate-900">
                    {finding.severity === 'blocking' ? 'Blocking' : finding.severity === 'warning' ? 'Warning' : 'Info'}: {finding.title}
                  </p>
                  <p className="mt-1 text-slate-700">{finding.detail}</p>
                  <p className="mt-1 text-xs text-slate-500">Suggested action: {finding.remediation}</p>
                </li>
              ))}
            </ul>
          )}

          {preflightScope === 'plan' && planPreflightIsCurrent && preflightReport.summary.blocking > 0 && (
            <label className="flex items-start gap-3 rounded-lg border border-red-300 bg-white p-3 text-sm text-red-900">
              <input
                type="checkbox"
                className="mt-1 rounded border-red-300"
                checked={approvedPreflightFingerprint === preflightReport.blockingFingerprint}
                onChange={(event) => setApprovedPreflightFingerprint(event.target.checked ? preflightReport.blockingFingerprint : null)}
                disabled={phase === 'running' || controlPending || preflightPending}
              />
              <span>
                I reviewed the blocking findings and explicitly approve starting this transfer despite the reported risks.
              </span>
            </label>
          )}
          {preflightScope === 'saved-job' && preflightReport.summary.blocking > 0 && (
            <label className="flex items-start gap-3 rounded-lg border border-red-300 bg-white p-3 text-sm text-red-900">
              <input
                type="checkbox"
                className="mt-1 rounded border-red-300"
                checked={approveSavedJobFindings}
                onChange={(event) => setApproveSavedJobFindings(event.target.checked)}
                disabled={controlPending}
              />
              <span>
                I reviewed the blocking findings and explicitly approve resuming this saved job despite the reported risks.
              </span>
            </label>
          )}
          {preflightScope === 'saved-job' && preflightError && (
            <p role="alert" className="text-sm text-red-800">{preflightError}</p>
          )}
        </section>
      )}

      <div className="grid grid-cols-12 gap-6 lg:gap-8">
        <div className="col-span-12 lg:col-span-4 space-y-4">
          <div className="bg-slate-50 p-5 rounded-xl border border-slate-200">
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-1">Mapped column links</p>
            <p className="text-4xl font-black text-primary tabular-nums">{totalMappedLinks}</p>
            <p className="text-xs text-slate-500 mt-1">
              Across {transferJobs.length} job{transferJobs.length === 1 ? '' : 's'}
            </p>
          </div>
          <div className="bg-slate-50 p-5 rounded-xl border border-slate-200">
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-1">Progress</p>
            <p className="text-4xl font-black text-slate-900 tabular-nums">{Math.round(progress)}%</p>
            <p className="text-xs text-slate-500 mt-1">
              {(jobStatus?.processedRows ?? 0).toLocaleString()} / {(jobStatus?.totalRows ?? 0).toLocaleString()} source rows
            </p>
          </div>
          <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-200 flex items-center justify-between gap-3">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-1">Status</p>
              <p
                className={`text-lg font-bold ${phase === 'completed'
                    ? 'text-emerald-600'
                    : phase === 'failed'
                      ? 'text-red-600'
                      : phase === 'cancelled' || phase === 'paused' || phase === 'awaiting-approval'
                        ? 'text-amber-700'
                        : phase === 'running'
                          ? 'text-primary'
                          : 'text-slate-600'
                  }`}
              >
                {statusLabel}
              </p>
            </div>
            <div className="w-12 h-12 bg-slate-50 rounded-full flex items-center justify-center border border-slate-100">
              {phase === 'running' ? (
                <RefreshCw className="text-primary animate-spin" size={22} />
              ) : phase === 'completed' ? (
                <CheckCircle2 className="text-emerald-500" size={22} />
              ) : phase === 'failed' ? (
                <XCircle className="text-red-500" size={22} />
              ) : phase === 'paused' || phase === 'cancelled' ? (
                <Pause className="text-amber-600" size={22} />
              ) : (
                <Activity className="text-slate-400" size={22} />
              )}
            </div>
          </div>

          <label className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              className="mt-1 rounded border-slate-300"
              checked={skipDuplicateKeys}
              disabled={phase === 'running'}
              onChange={(e) => setSkipDuplicateKeys(e.target.checked)}
            />
            <span>
              <span className="font-bold text-slate-900">Skip duplicate keys</span>
              <span className="block text-xs text-slate-500 mt-1">
                Uses INSERT IGNORE when a row would break a UNIQUE constraint (e.g. several source rows with the same
                name). Without this, the transfer stops on the first duplicate.
              </span>
            </span>
          </label>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 text-sm text-slate-700">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                className="mt-1 rounded border-slate-300"
                checked={verificationPolicy.enabled}
                disabled={phase === 'running'}
                onChange={(e) => setVerificationPolicy((prev) => ({...prev, enabled: e.target.checked}))}
              />
              <span>
                <span className="font-bold text-slate-900">Post-transfer data quality verification</span>
                <span className="block text-xs text-slate-500 mt-0.5">
                  Reconciles row counts, key coverage, foreign-key validity, aggregate checksums, and optional sampled rows.
                </span>
              </span>
            </label>

            {verificationPolicy.enabled && (
              <div className="space-y-2.5 pt-2 border-t border-slate-100 text-xs">
                <label className="block space-y-1">
                  <span className="font-bold text-slate-700">Verification policy on drift</span>
                  <select
                    value={verificationPolicy.mode}
                    disabled={phase === 'running'}
                    onChange={(e) =>
                      setVerificationPolicy((prev) => ({
                        ...prev,
                        mode: e.target.value as VerificationPolicyMode,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800"
                  >
                    <option value="advisory">Report drift only (complete job)</option>
                    <option value="require-approval">Require operator approval on drift</option>
                    <option value="block-completion">Block completion (fail job on drift)</option>
                  </select>
                </label>

                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="rounded border-slate-300"
                      checked={verificationPolicy.keyCoverageValidation}
                      disabled={phase === 'running'}
                      onChange={(e) =>
                        setVerificationPolicy((prev) => ({...prev, keyCoverageValidation: e.target.checked}))
                      }
                    />
                    <span>Primary &amp; unique-key coverage</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="rounded border-slate-300"
                      checked={verificationPolicy.foreignKeyValidation}
                      disabled={phase === 'running'}
                      onChange={(e) =>
                        setVerificationPolicy((prev) => ({...prev, foreignKeyValidation: e.target.checked}))
                      }
                    />
                    <span>Foreign-key validity (orphan check)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="rounded border-slate-300"
                      checked={verificationPolicy.checksumValidation}
                      disabled={phase === 'running'}
                      onChange={(e) =>
                        setVerificationPolicy((prev) => ({...prev, checksumValidation: e.target.checked}))
                      }
                    />
                    <span>Aggregate SHA-256 XOR checksum</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="rounded border-slate-300"
                      checked={verificationPolicy.sampleComparison}
                      disabled={phase === 'running'}
                      onChange={(e) =>
                        setVerificationPolicy((prev) => ({...prev, sampleComparison: e.target.checked}))
                      }
                    />
                    <span>Sampled-row value comparison</span>
                  </label>
                  {verificationPolicy.sampleComparison && (
                    <label className="flex items-center justify-between gap-2 pl-5 pt-1">
                      <span className="text-slate-600">Sample size (1–500)</span>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        value={verificationPolicy.sampleSize}
                        disabled={phase === 'running'}
                        onChange={(e) => {
                          const n = Math.max(1, Math.min(500, Math.floor(Number(e.target.value) || 1)));
                          setVerificationPolicy((prev) => ({...prev, sampleSize: n}));
                        }}
                        className="w-20 rounded border border-slate-200 bg-white px-2 py-1 text-right font-mono text-xs"
                      />
                    </label>
                  )}
                </div>
              </div>
            )}
          </div>

          {!jobId || (phase !== 'paused' && phase !== 'failed') ? (
            <button
              type="button"
              onClick={() => void runPreflight()}
              disabled={!canRun || preflightPending || phase === 'running' || controlPending}
              className="w-full rounded-xl border border-primary/30 bg-white py-2.5 text-sm font-bold text-primary hover:bg-primary/5 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {preflightPending ? 'Preflight running…' : 'Run read-only preflight'}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void (
              jobId && (phase === 'paused' || phase === 'failed')
                ? controlJob('resume', approveSavedJobFindings)
                : startMappedTransfer()
            )}
            disabled={
              (!canRun && !(jobId && (phase === 'paused' || phase === 'failed'))) ||
              phase === 'running' ||
              controlPending ||
              preflightPending ||
              Boolean(jobId && !jobStatus) ||
              (!(jobId && (phase === 'paused' || phase === 'failed')) &&
                (!planPreflightIsCurrent || (hasPlanBlockers && !planBlockersApproved))) ||
              (preflightScope === 'saved-job' &&
                preflightReport?.summary.blocking !== undefined &&
                preflightReport.summary.blocking > 0 &&
                !approveSavedJobFindings)
            }
            className="w-full primary-gradient text-white font-bold py-3 rounded-xl shadow-md hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed transition-all text-sm"
          >
            {controlPending && phase !== 'running'
              ? 'Validating and queueing…'
              : phase === 'running'
              ? 'Transfer running…'
              : jobId && !jobStatus
                ? 'Loading saved job…'
              : phase === 'paused' || phase === 'failed'
                ? preflightScope === 'saved-job' && preflightReport?.summary.blocking && !approveSavedJobFindings
                  ? 'Review preflight findings to resume'
                  : 'Resume saved job'
                : phase === 'completed' || phase === 'cancelled'
                ? 'Run transfer again'
                : 'Start mapped data transfer'}
          </button>
          {jobId && (
            <button
              type="button"
              className="block w-full text-center text-xs text-primary underline"
              onClick={() => {
                void downloadApiFile('/api/audit-export', 'databridge-audit.json').then((result) => {
                  if (result.ok === false) appendLog('ERROR', result.message);
                });
              }}
            >
              Export audit events
            </button>
          )}
          {phase === 'idle' && canRun && (
            <p className="text-[11px] text-slate-500 text-center">
              Runs against the Vite dev server API (MySQL INSERT batches). Errors from the database appear in the log and
              status.
            </p>
          )}
        </div>

        <div className="col-span-12 lg:col-span-8 space-y-6">
          <div className="bg-white p-6 lg:p-8 rounded-xl shadow-lg border border-slate-200">
            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-4 mb-6">
              <div>
                <h3 className="text-xl font-bold text-slate-900">Transfer progress</h3>
                <p className="text-sm text-slate-500 mt-1">
                  {transferJobs.length} job{transferJobs.length === 1 ? '' : 's'} ·{' '}
                  <strong>{totalMappedLinks}</strong> target→source column link
                  {totalMappedLinks === 1 ? '' : 's'} total.
                </p>
              </div>
              <div className="flex gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void controlJob('pause')}
                  disabled={phase !== 'running' || Boolean(jobStatus?.pauseRequested) || controlPending}
                  className="bg-slate-100 text-slate-800 font-bold py-2 px-4 rounded-lg hover:bg-slate-200 transition-all text-xs flex items-center gap-2 disabled:opacity-40"
                >
                  <Pause size={14} /> {jobStatus?.pauseRequested ? 'Pausing…' : 'Pause'}
                </button>
                <button
                  type="button"
                  onClick={() => void controlJob('cancel')}
                  disabled={(phase !== 'running' && phase !== 'paused' && phase !== 'awaiting-approval') || Boolean(jobStatus?.cancelRequested) || controlPending}
                  className="bg-red-600 text-white font-bold py-2 px-4 rounded-lg hover:brightness-110 transition-all text-xs flex items-center gap-2 shadow-md disabled:opacity-40"
                >
                  <XCircle size={14} /> {jobStatus?.cancelRequested ? 'Cancelling…' : 'Cancel'}
                </button>
              </div>
            </div>

            <div className="mb-8">
              <div className="flex justify-between text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2">
                <span>0%</span>
                <span className="text-primary text-sm normal-case">{Math.round(progress)}% completed</span>
                <span>100%</span>
              </div>
              <p className="text-xs text-slate-500 mb-2">
                Inserted {(jobStatus?.insertedRows ?? 0).toLocaleString()} · skipped {(jobStatus?.skippedRows ?? 0).toLocaleString()}
                {jobStatus ? ` · job ${jobStatus.currentJobIndex + 1} of ${transferJobs.length}` : ''}
              </p>
              <div className="h-6 w-full bg-slate-100 rounded-full overflow-hidden p-1 shadow-inner">
                <motion.div
                  className={`h-full rounded-full shadow-[0_0_15px_rgba(16,185,129,0.35)] ${phase === 'failed' ? 'bg-red-500' : 'bg-emerald-500'}`}
                  initial={{ width: '0%' }}
                  animate={{ width: `${progress}%` }}
                  transition={{ duration: 0.2 }}
                />
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-[10px] font-bold text-slate-400 uppercase tracking-widest flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  Live log console
                </h4>
                <span className="text-[10px] font-mono text-slate-400">mapped transfer</span>
              </div>
              <div className="bg-slate-950 rounded-lg p-4 font-mono text-[11px] leading-relaxed min-h-[220px] max-h-72 overflow-y-auto shadow-inner border border-slate-800">
                {logs.length === 0 ? (
                  <p className="text-slate-600">
                    Logs appear when you start a transfer. They reference your databases, tables, and mapped columns.
                  </p>
                ) : (
                  <div className="space-y-1">
                    {logs.map((line, i) => (
                      <p
                        key={i}
                        className={`break-words ${line.includes('SUCCESS:')
                            ? 'text-emerald-400'
                            : line.includes('WARN:')
                              ? 'text-amber-400'
                              : 'text-sky-300'
                          }`}
                      >
                        {line}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {jobStatus && (jobStatus.verification || (jobStatus.results.length > 0 && (phase === 'completed' || phase === 'awaiting-approval' || phase === 'failed'))) && (
            <section
              aria-labelledby="verification-report-title"
              className={`rounded-xl border p-5 space-y-4 ${
                jobStatus.verification?.status === 'failed'
                  ? 'border-red-200 bg-red-50/70'
                  : jobStatus.verification?.status === 'awaiting_approval' || jobStatus.verification?.status === 'drift_detected'
                    ? 'border-amber-200 bg-amber-50/70'
                    : 'border-emerald-200 bg-emerald-50/60'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 id="verification-report-title" className="text-lg font-bold text-slate-900 flex items-center gap-2">
                    <ShieldCheck size={18} className="text-primary shrink-0" />
                    Post-transfer data quality verification
                  </h3>
                  {jobStatus.verification ? (
                    <p className="mt-1 text-xs text-slate-600">
                      Read-only reconciliation · {new Date(jobStatus.verification.generatedAt).toLocaleString()} · Policy:{' '}
                      <strong className="uppercase">{jobStatus.verification.policy.mode}</strong>
                      {jobStatus.verification.approvedAt
                        ? ` · Approved ${new Date(jobStatus.verification.approvedAt).toLocaleString()}`
                        : ''}
                    </p>
                  ) : (
                    <p className="mt-1 text-xs text-slate-600">
                      Verification was not run for this job yet. Run it now to reconcile source and target tables.
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {jobStatus.verification && (
                    <>
                      <span
                        className={`rounded-full px-3 py-1 text-xs font-bold ${
                          jobStatus.verification.status === 'passed' || jobStatus.verification.status === 'approved'
                            ? 'bg-emerald-100 text-emerald-800'
                            : jobStatus.verification.status === 'failed'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {jobStatus.verification.status === 'passed'
                          ? 'Verified'
                          : jobStatus.verification.status === 'approved'
                            ? 'Approved'
                            : jobStatus.verification.status === 'awaiting_approval'
                              ? 'Awaiting approval'
                              : jobStatus.verification.status === 'failed'
                                ? 'Blocked'
                                : jobStatus.verification.status === 'drift_detected'
                                  ? 'Drift detected'
                                  : 'Skipped'}
                      </span>
                      <span className="rounded-full bg-red-100 px-2.5 py-1 text-xs font-bold text-red-800">
                        {jobStatus.verification.summary.mismatch} mismatches
                      </span>
                      <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-800">
                        {jobStatus.verification.summary.warning} warnings
                      </span>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => void runPostTransferVerification()}
                    disabled={verificationPending || phase === 'running'}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    {verificationPending ? 'Verifying…' : jobStatus.verification ? 'Re-run verification' : 'Run verification'}
                  </button>
                  {jobStatus.verification && jobId && (
                    <button
                      type="button"
                      onClick={() => {
                        void downloadApiFile(
                          `/api/migration-jobs/${jobId}/verification?download=1`,
                          `databridge-verification-${jobId}.json`,
                        ).then((result) => {
                          if (result.ok === false) setVerificationError(result.message);
                        });
                      }}
                      className="rounded-lg border border-primary/30 bg-white px-3 py-1.5 text-xs font-bold text-primary hover:bg-primary/5"
                    >
                      Download JSON
                    </button>
                  )}
                </div>
              </div>

              {verificationError && <p role="alert" className="text-sm text-red-700">{verificationError}</p>}

              {jobStatus.verification && (
                <>
                  <div className="space-y-3">
                    {jobStatus.verification.tables.map((table) => (
                      <div
                        key={`${table.jobIndex}-${table.sourceTable}-${table.targetTable}`}
                        className="rounded-lg border border-slate-200/80 bg-white/90 p-3.5 space-y-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-bold text-slate-900 font-mono">
                            Job {table.jobIndex + 1}: {table.sourceTable} → {table.targetTable}
                          </p>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                              table.status === 'matched'
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {table.status === 'matched' ? 'Matched' : 'Drift detected'}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-slate-700">
                          <div className="rounded bg-slate-50 p-2">
                            <p className="text-[10px] uppercase text-slate-400 font-bold">Source / Target</p>
                            <p className="font-bold text-slate-900 tabular-nums">
                              {table.rowCounts.sourceRows.toLocaleString()} → {table.rowCounts.targetRows.toLocaleString()}
                            </p>
                            {table.rowCounts.expectedSourceRows !== table.rowCounts.sourceRows && (
                              <p className="text-[10px] text-slate-500">
                                Eligible: {table.rowCounts.expectedSourceRows.toLocaleString()}
                              </p>
                            )}
                          </div>
                          <div className="rounded bg-slate-50 p-2">
                            <p className="text-[10px] uppercase text-slate-400 font-bold">Row outcomes</p>
                            <p className="font-semibold text-slate-800 tabular-nums">
                              +{table.rowCounts.insertedRows.toLocaleString()} in · {table.rowCounts.skippedRows.toLocaleString()} skip
                            </p>
                            <p className="text-[10px] text-slate-500 tabular-nums">
                              {table.rowCounts.failedRows.toLocaleString()} failed · {table.rowCounts.updatedRows.toLocaleString()} updated
                            </p>
                          </div>
                          <div className="rounded bg-slate-50 p-2">
                            <p className="text-[10px] uppercase text-slate-400 font-bold">Checksum</p>
                            <p className="font-bold text-slate-900 capitalize">{table.checksum.status}</p>
                            {table.checksum.sourceChecksum && (
                              <p className="text-[10px] font-mono text-slate-500 truncate" title={table.checksum.sourceChecksum}>
                                {table.checksum.sourceChecksum.slice(0, 12)}…
                              </p>
                            )}
                          </div>
                          <div className="rounded bg-slate-50 p-2">
                            <p className="text-[10px] uppercase text-slate-400 font-bold">Sampled rows</p>
                            <p className="font-bold text-slate-900 capitalize">{table.sampleComparison.status}</p>
                            {table.sampleComparison.sampledRows > 0 && (
                              <p className="text-[10px] text-slate-500 tabular-nums">
                                {table.sampleComparison.matchedRows}/{table.sampleComparison.sampledRows} matched
                              </p>
                            )}
                          </div>
                        </div>

                        {table.keyCoverage.length > 0 && (
                          <div className="text-[11px] text-slate-600">
                            <span className="font-bold text-slate-700">Key coverage: </span>
                            {table.keyCoverage
                              .map((k) =>
                                k.mapped
                                  ? `${k.indexName} (${k.coveragePercent?.toFixed(1)}%, ${k.missingKeyCount ?? 0} missing)`
                                  : `${k.indexName} (unmapped)`,
                              )
                              .join(' · ')}
                          </div>
                        )}
                        {table.foreignKeyValidity.length > 0 && (
                          <div className="text-[11px] text-slate-600">
                            <span className="font-bold text-slate-700">Foreign keys: </span>
                            {table.foreignKeyValidity
                              .map((fk) =>
                                fk.valid
                                  ? `${fk.columnName} → ${fk.referencedTable} (valid)`
                                  : `${fk.columnName} → ${fk.referencedTable} (${fk.orphanCount} orphan(s))`,
                              )
                              .join(' · ')}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {jobStatus.verification.findings.length === 0 ? (
                    <p className="text-sm font-semibold text-emerald-800">
                      All post-transfer data quality checks passed with no drift or unresolved mismatches.
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {jobStatus.verification.findings.map((finding) => (
                        <li
                          key={finding.id}
                          className={`rounded-lg border bg-white/90 p-3 text-sm ${
                            finding.severity === 'mismatch'
                              ? 'border-red-200'
                              : finding.severity === 'warning'
                                ? 'border-amber-200'
                                : 'border-slate-200'
                          }`}
                        >
                          <p className="font-bold text-slate-900">
                            {finding.severity === 'mismatch'
                              ? 'Mismatch'
                              : finding.severity === 'warning'
                                ? 'Warning'
                                : 'Info'}
                            : {finding.title}
                          </p>
                          <p className="mt-1 text-slate-700 text-xs">{finding.detail}</p>
                          <p className="mt-1 text-[11px] text-slate-500">Suggested action: {finding.remediation}</p>
                        </li>
                      ))}
                    </ul>
                  )}

                  {phase === 'awaiting-approval' && jobStatus.verification.status === 'awaiting_approval' && (
                    <div className="rounded-lg border border-amber-300 bg-white p-4 space-y-3">
                      <label className="flex items-start gap-3 text-sm text-amber-950 cursor-pointer">
                        <input
                          type="checkbox"
                          className="mt-1 rounded border-amber-400"
                          checked={approvedMismatchFingerprint === jobStatus.verification.mismatchFingerprint}
                          onChange={(e) =>
                            setApprovedMismatchFingerprint(
                              e.target.checked ? jobStatus.verification!.mismatchFingerprint : null,
                            )
                          }
                          disabled={verificationPending}
                        />
                        <span>
                          I reviewed the post-transfer drift and unresolved mismatches and explicitly approve marking
                          this migration job as Completed.
                        </span>
                      </label>
                      <button
                        type="button"
                        onClick={() => void approveVerificationDrift()}
                        disabled={
                          verificationPending ||
                          approvedMismatchFingerprint !== jobStatus.verification.mismatchFingerprint
                        }
                        className="rounded-lg bg-amber-600 px-4 py-2 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-40"
                      >
                        {verificationPending ? 'Approving…' : 'Approve drift & complete job'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </section>
          )}

          <div className="bg-slate-50 rounded-xl border border-slate-200 p-5">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Link2 size={16} className="text-primary" />
                Column map in this run
              </h4>
              <span className="text-[10px] font-bold text-slate-500">{totalMappedLinks} link(s)</span>
            </div>
            {totalMappedLinks === 0 ? (
              <p className="text-sm text-slate-500">No mappings — define them on the Column Mapping step.</p>
            ) : (
              <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-white space-y-4 p-3">
                {transferJobs.map((job, ji) => (
                  <div key={`${job.sourceTable}-${job.targetTable}-${ji}`}>
                    <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wide mb-2">
                      Job {ji + 1}: {job.sourceTable} → {job.targetTable}
                    </p>
                    <table className="w-full text-xs">
                      <thead className="bg-slate-100 text-slate-500 uppercase tracking-wide">
                        <tr>
                          <th className="text-left px-3 py-2 font-bold">Value</th>
                          <th className="w-8" />
                          <th className="text-left px-3 py-2 font-bold">Target column</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(Object.entries(job.columnBindings) as [string, ColumnBinding][]).map(
                          ([targetCol, bind]) => (
                          <tr key={`${ji}-${targetCol}`} className="border-t border-slate-100">
                            <td className="px-3 py-2 font-mono text-slate-700">
                              {bind.kind === 'source' ? (
                                bind.sourceColumn
                              ) : bind.value === null ? (
                                <span className="text-amber-800">NULL</span>
                              ) : (
                                <span className="text-violet-800">&quot;{bind.value}&quot;</span>
                              )}
                            </td>
                            <td className="text-center text-primary">
                              <ArrowRight size={12} className="inline" />
                            </td>
                            <td className="px-3 py-2 font-mono font-semibold text-slate-900">{targetCol}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-slate-50 p-5 rounded-xl border border-slate-200">
              <ShieldCheck className="text-emerald-600/80 mb-2" size={22} />
              <h4 className="text-sm font-bold text-slate-900">Mapping integrity</h4>
              <p className="text-xs text-slate-500 mt-1">
                Only columns you mapped (source or fixed value) are sent; other target columns rely on DB defaults or
                NULL.
              </p>
            </div>
            <div className="bg-slate-50 p-5 rounded-xl border border-slate-200">
              <Activity className="text-primary/80 mb-2" size={22} />
              <h4 className="text-sm font-bold text-slate-900">Next steps</h4>
              <p className="text-xs text-slate-500 mt-1">
                Production requires an authenticated backend with durable shared job storage, encrypted secret management, and the job status/control endpoints documented in the API reference.
              </p>
            </div>
          </div>
        </div>
      </div>
    </motion.div>
  );
}
