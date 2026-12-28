import { useEffect, useState, type ReactNode } from 'react';
import { getDeviceDeleteCount } from '../../api/assets';
import { t } from '../../i18n';
import { ConfirmDialog } from './ConfirmDialog';
import { Checkbox } from './Fields';

interface DeleteDialogProps {
  title: string;
  message: ReactNode;
  /** `deleteFromDevice`: what the user set the box "Also delete from my phone" to, undefined when it was not clicked. */
  onConfirm: (deleteFromDevice: boolean | undefined) => void | Promise<unknown>;
  onClose: () => void;
  /** For photos that may be in the trash: the box then starts as it was chosen when they were moved there. */
  storedFor?: string[];
}

/** The "delete these photos?" popup. The box starts unticked, or for `storedFor` as those photos have it. */
export function DeleteDialog({ title, message, onConfirm, onClose, storedFor }: DeleteDialogProps) {
  const [choice, setChoice] = useState<boolean>();
  const [stored, setStored] = useState({ ticked: 0, total: 0 });
  useEffect(() => {
    if (!storedFor?.length) return;
    let open = true;
    // if this cannot be read the box stays unticked, and an unclicked box still keeps what is stored
    getDeviceDeleteCount(storedFor).then(
      ({ count }) => open && setStored({ ticked: count, total: storedFor.length }),
      () => undefined,
    );
    return () => {
      open = false;
    };
    // asked once, when the popup opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const all = stored.ticked > 0 && stored.ticked === stored.total;
  const some = choice === undefined && stored.ticked > 0 && !all;
  const checked = choice ?? all;
  return (
    <ConfirmDialog
      title={title}
      message={
        <>
          <p className="mb-3">{message}</p>
          <Checkbox label={t('Also delete from my phone')} checked={checked} indeterminate={some} onChange={setChoice} />
          {checked && <p className="mt-2">{t('The phone app removes its copy the next time it is opened.')}</p>}
          {some && <p className="mt-2">{t('Already set to be deleted from your phone: {count} of {total}.', { count: stored.ticked, total: stored.total })}</p>}
          {!checked && all && <p className="mt-2">{t('The phone keeps these, or takes them back out of its bin.')}</p>}
        </>
      }
      confirmText="Delete"
      danger
      onClose={onClose}
      onConfirm={() => onConfirm(choice)}
    />
  );
}
