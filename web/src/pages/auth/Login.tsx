import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { mdiLogin } from '@mdi/js';
import { errorMessage } from '../../api/client';
import { AuthLayout } from '../../components/layout/AuthLayout';
import { Button } from '../../components/ui/Button';
import { Checkbox, TextField } from '../../components/ui/Fields';
import { PageSpinner } from '../../components/ui/Spinner';
import { useServerConfig } from '../../hooks/useServer';
import { t } from '../../i18n';
import { useAuth } from '../../state/AuthProvider';

/** Only follow "continue" links that stay on this site. */
const safeTarget = (value: string | null) => (value && value.startsWith('/') && !value.startsWith('//') ? value : '/photos');

export default function Login() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { user, login } = useAuth();
  const serverConfig = useServerConfig();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // Off by default: the login ends when the browser closes. Tick it on a device of your own to stay logged in.
  const [rememberMe, setRememberMe] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const target = safeTarget(params.get('continue'));

  if (serverConfig.isLoading) return <PageSpinner />;
  if (serverConfig.data && !serverConfig.data.isInitialized) return <Navigate to="/auth/register" replace />;
  if (user) return <Navigate to={target} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(email, password, rememberMe);
      navigate(target, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title={t('Login')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <TextField label={t('Email')} type="email" autoComplete="email" required value={email} onChange={setEmail} />
        <TextField label={t('Password')} type="password" autoComplete="current-password" required value={password} onChange={setPassword} />
        <Checkbox label={t('Remember me on this device')} checked={rememberMe} onChange={setRememberMe} />
        {error && <p className="text-sm text-danger">{error}</p>}
        <Button type="submit" icon={mdiLogin} loading={busy}>
          {t('Login')}
        </Button>
      </form>
    </AuthLayout>
  );
}
