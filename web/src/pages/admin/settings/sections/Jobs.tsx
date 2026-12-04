import { useState } from 'react';
import { mdiPlay, mdiPlaylistPlay, mdiStop } from '@mdi/js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getJobs, runAllJobs, runOneJob, stopAllJobs, stopOneJob, type JobInfo, type JobsStatus } from '../../../../api/admin';
import { errorMessage } from '../../../../api/client';
import { Button } from '../../../../components/ui/Button';
import { Spinner } from '../../../../components/ui/Spinner';
import { useRun } from '../../../../hooks/useRun';
import { t } from '../../../../i18n';
import { cx } from '../../../../lib/cx';
import { formatDateTime } from '../../../../lib/format';
import { SchemaFields, type Field } from '../SchemaFields';

const fields: Field[] = [
  { path: 'jobs.startTime', type: 'time', label: 'Daily start time', help: "All jobs below run once a day at this time (the server's clock)." },
];

/** How a job stands, in a line under its text: never run, waiting, running, stopping, or how its last run ended. */
function JobState({ job }: { job: JobInfo }) {
  if (job.state === 'running' || job.state === 'stopping') {
    return (
      <p className="flex items-center gap-1.5 text-xs text-primary">
        <Spinner size={12} /> {job.state === 'running' ? t('Running…') : t('Stopping…')}
      </p>
    );
  }
  const note = job.note ? `: ${job.note}` : '';
  const [text, color] =
    job.state === 'waiting'
      ? [t('Waiting for its turn'), 'text-muted']
      : job.state === 'done'
        ? [t('Done {time}', { time: formatDateTime(job.finishedAt) }) + note, 'text-muted']
        : job.state === 'stopped'
          ? [t('Stopped {time}', { time: formatDateTime(job.finishedAt) }) + note, 'text-muted']
          : job.state === 'failed'
            ? [t('Failed {time}: {error}', { time: formatDateTime(job.finishedAt), error: job.error ?? '' }), 'text-danger']
            : [t('Not run yet'), 'text-muted'];
  return <p className={cx('text-xs break-words', color)}>{text}</p>;
}

export default function Jobs() {
  const run = useRun();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  // while a run goes on (started here, by another admin, or by the daily schedule) the status is asked for every moment
  const jobs = useQuery({
    queryKey: ['admin-jobs'],
    queryFn: getJobs,
    refetchInterval: (query) => (query.state.data?.running ? 1500 : false),
  });
  const running = jobs.data?.running ?? false;
  // something that Stop can still reach: a job that runs or waits (one that is already stopping cannot be stopped again)
  const stoppable = (jobs.data?.jobs ?? []).some((job) => job.state === 'running' || job.state === 'waiting');

  /** Start or stop (a request that answers with the new status). */
  const act = async (action: () => Promise<JobsStatus>) => {
    setBusy(true);
    const result = await run(action);
    setBusy(false);
    if (result.ok) qc.setQueryData(['admin-jobs'], result.data);
    else void jobs.refetch(); // most likely the run began or ended meanwhile: show how it stands
  };

  return (
    <div className="flex flex-col gap-4">
      <SchemaFields fields={fields} />
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-medium text-primary uppercase">{t('Jobs, in the order they run')}</h4>
          {running ? (
            <Button size="sm" variant="danger-outline" icon={mdiStop} loading={busy} disabled={!stoppable} onClick={() => act(stopAllJobs)}>
              {t('Stop all jobs')}
            </Button>
          ) : (
            <Button size="sm" icon={mdiPlaylistPlay} loading={busy} onClick={() => act(runAllJobs)}>
              {t('Run all jobs now')}
            </Button>
          )}
        </div>
        <p className="text-xs text-muted">{t('A job runs with the settings as they are saved, not with unsaved changes. A job that is stopped ends at its next safe point, so nothing is left half done.')}</p>
        {jobs.error && <p className="text-sm text-danger">{errorMessage(jobs.error)}</p>}
        <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm">
          {(jobs.data?.jobs ?? []).map((job) => (
            <li key={job.id}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium">{t(job.name)}</p>
                  <p className="text-xs text-muted">{t(job.text)}</p>
                  <JobState job={job} />
                </div>
                {job.state === 'running' || job.state === 'waiting' ? (
                  <Button size="sm" variant="danger-outline" icon={mdiStop} className="shrink-0 whitespace-nowrap" disabled={busy} onClick={() => act(() => stopOneJob(job.id))}>
                    {t('Stop job')}
                  </Button>
                ) : job.state === 'stopping' ? (
                  <Button size="sm" variant="outline" loading className="shrink-0 whitespace-nowrap">
                    {t('Stopping…')}
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" icon={mdiPlay} className="shrink-0 whitespace-nowrap" disabled={running || busy} onClick={() => act(() => runOneJob(job.id))}>
                    {t('Run job')}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
