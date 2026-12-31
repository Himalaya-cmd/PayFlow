import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, Mail, UserRound, ShieldCheck } from 'lucide-react';
import { signIn, explain } from './api';
import { checkoutDestination, password } from './model';
import { Logo, Password, Alert } from './shared';
import { Landscape } from './Landscape';

export function Auth({ message }: { message?: string }) {
  const { pathname, state } = useLocation();
  const checkout = checkoutDestination(pathname, state);
  const create = pathname === '/register';
  const navigate = useNavigate();
  const schema = z.object({
    fullName: create
      ? z.string().trim().min(1, 'Enter your full name.').max(255)
      : z.string().optional(),
    email: z.string().trim().max(255).email('Enter a valid email address.'),
    password: create ? password : z.string().min(1, 'Enter your password.'),
  });
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });
  const submit = handleSubmit(async data => {
    try {
      await signIn(create ? 'register' : 'login', data);
      // Checkout stays on its route or resumes via the authenticated router.
      // The session store can unmount this form before signIn resolves.
      if (!checkout) navigate('/', { replace: true });
    } catch (error) {
      setError('root', { message: explain(error) });
    }
  });
  return (
    <main className="auth">
      <section className="authSide">
        <Logo />
        <div className="authContent">
          <h1>{create ? 'Create your wallet' : 'Welcome back'}</h1>
          <p className="sub mt-2">
            {create
              ? 'Set up your PayFlow account to get started.'
              : 'Sign in to your PayFlow account.'}
          </p>
          {message && !errors.root && (
            <p role="status" className="note mt-5">
              {message}
            </p>
          )}
          <form onSubmit={submit} noValidate className="space-y-5 mt-8">
            {create && (
              <div>
                <label htmlFor="fullName">Full name</label>
                <div className="control">
                  <UserRound />
                  <input
                    {...register('fullName')}
                    id="fullName"
                    placeholder="Your full name"
                    autoComplete="name"
                    aria-invalid={!!errors.fullName}
                  />
                </div>
                <Alert text={errors.fullName?.message} />
              </div>
            )}
            <div>
              <label htmlFor="email">Email address</label>
              <div className="control">
                <Mail />
                <input
                  {...register('email')}
                  id="email"
                  type="email"
                  placeholder="you@example.com"
                  autoComplete="email"
                  aria-invalid={!!errors.email}
                />
              </div>
              <Alert text={errors.email?.message} />
            </div>
            <Password
              field={register('password')}
              create={create}
              error={errors.password?.message}
            />
            <Alert text={errors.root?.message} />
            <button disabled={isSubmitting} className="primary mt-2">
              {isSubmitting ? 'Please wait…' : create ? 'Create account' : 'Sign in'}
              <ArrowRight size={19} />
            </button>
          </form>
          <p className="text-center sub mt-7">
            {create ? 'Already have an account?' : 'New to PayFlow?'}{' '}
            <Link
              className="textBtn"
              to={create ? (checkout ?? '/login') : '/register'}
              state={{ checkout }}
            >
              {create ? 'Sign in' : 'Create account'}
            </Link>
          </p>
        </div>
        <div className="authFoot">
          <ShieldCheck size={17} /> Simulated wallet · No real money
        </div>
      </section>
      <div className="hero">
        <Landscape />
        <div className="heroText">
          <strong>Money in motion.</strong>
          <span>Send, receive and track every rupee in one place.</span>
        </div>
      </div>
    </main>
  );
}
