import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Monitor, ShieldCheck } from 'lucide-react';
import { api, endSession, explain } from './api';
import { date, type User, type Session, password } from './model';
import { Alert, Trouble, Password, Loading } from './shared';

const schema = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password.'),
    newPassword: password,
    confirm: z.string(),
  })
  .refine(v => v.confirm === v.newPassword, {
    path: ['confirm'],
    message: 'Passwords do not match.',
  });
function ChangePassword() {
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });
  return (
    <form
      className="panel space-y-5"
      noValidate
      onSubmit={handleSubmit(async ({ currentPassword, newPassword }) => {
        try {
          await endSession('/auth/change-password', { currentPassword, newPassword });
        } catch (error) {
          setError('root', { message: explain(error) });
        }
      })}
    >
      <h2>Change password</h2>
      <Password
        field={register('currentPassword')}
        label="Current password"
        error={errors.currentPassword?.message}
      />
      <Password
        field={register('newPassword')}
        label="New password"
        create
        error={errors.newPassword?.message}
      />
      <Password
        field={register('confirm')}
        label="Confirm new password"
        create
        error={errors.confirm?.message}
      />
      <p className="sub text-sm">Changing your password signs you out of every session.</p>
      <Alert text={errors.root?.message} />
      <button disabled={isSubmitting} className="primary">
        {isSubmitting ? 'Updating…' : 'Update password'}
      </button>
    </form>
  );
}
function Sessions() {
  const q = useQuery({
    queryKey: ['sessions'],
    queryFn: () => api<{ sessions: Session[] }>('/auth/sessions'),
    refetchInterval: 20000,
  });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function revoke(s: Session) {
    setBusy(true);
    setMessage('');
    try {
      const path = '/auth/sessions/' + s.id;
      if (s.current) await endSession(path);
      else {
        await api(path, 'DELETE');
        await q.refetch();
      }
    } catch (error) {
      setMessage(explain(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="panel">
      <h2 className="flex items-center gap-2">
        <ShieldCheck />
        Active sessions
      </h2>
      <Alert text={message} />
      {q.error ? (
        <Trouble query={q} />
      ) : q.data ? (
        q.data.sessions.map(s => (
          <div key={s.id} className="entry">
            <Monitor size={19} />
            <div className="grow">
              <strong>{s.current ? 'This browser' : 'Session ' + s.id.slice(0, 8)}</strong>
              <span className="meta">Started {date(s.createdAt)}</span>
              <span className="meta">Expires {date(s.expiresAt)}</span>
            </div>
            <button className="textBtn" disabled={busy} onClick={() => void revoke(s)}>
              {s.current ? 'End session' : 'Revoke'}
            </button>
          </div>
        ))
      ) : (
        <Loading />
      )}
    </div>
  );
}
export function Profile({ user }: { user: User }) {
  return (
    <>
      <h1>Profile & security</h1>
      <div className="profile grid gap-6 mt-7 md:grid-cols-2 items-start">
        <div className="space-y-6 min-w-0">
          <div className="panel flex items-center gap-4">
            <div className="avatar">{user.fullName[0].toUpperCase()}</div>
            <div className="min-w-0">
              <h2>{user.fullName}</h2>
              <p className="sub">{user.email}</p>
            </div>
          </div>
          <Sessions />
        </div>
        <ChangePassword />
      </div>
    </>
  );
}
