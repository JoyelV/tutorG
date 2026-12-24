import React, { useState } from 'react';
import { errorMessage } from '../../../infrastructure/api/api';
import { authService, Role } from '../../../infrastructure/api/authService';
import AccountCard, { buttonClasses, inputClasses } from './AccountCard';

const ForgotPassword: React.FC<{ role: Role }> = ({ role }) => {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSending(true);
    try {
      await authService.forgotPassword(role, email);
      setSent(true);
    } catch (err) {
      setError(errorMessage(err, 'The link could not be sent. Please try again.'));
    } finally {
      setSending(false);
    }
  };

  if (sent) {
    return (
      <AccountCard title="Check your email">
        <p className="text-center text-gray-700" role="status">
          If <strong>{email}</strong> has an account, we have sent it a link to choose a new password. The link works
          once, for 30 minutes.
        </p>
        <button type="button" onClick={() => setSent(false)} className="w-full mt-6 text-blue-500 hover:underline">
          Send it again or use another address
        </button>
      </AccountCard>
    );
  }

  return (
    <AccountCard title="Forgot Password">
      <form onSubmit={handleSubmit} className="space-y-6">
        <div>
          <label htmlFor="email" className="block text-gray-700 font-medium mb-2">Email address</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={inputClasses} />
        </div>
        <button type="submit" disabled={sending} className={buttonClasses}>{sending ? 'Sending…' : 'Send link'}</button>
        {error && <p className="text-center text-red-500 font-semibold" role="alert">{error}</p>}
      </form>
    </AccountCard>
  );
};

export default ForgotPassword;
