import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { errorMessage } from '../../../infrastructure/api/api';
import { authService, Role } from '../../../infrastructure/api/authService';
import { useLinkToken } from '../../../utils/linkToken';
import AccountCard, { buttonClasses, inputClasses } from './AccountCard';

const PAGES: Record<Role, { login: string; forgot: string }> = {
  user: { login: '/login', forgot: '/forgot-password' },
  instructor: { login: '/instructor', forgot: '/instructor/forgot-password' },
  admin: { login: '/admin', forgot: '/admin/forgot-password' },
};

const isStrongPassword = (password: string): boolean =>
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%?&#])[A-Za-z\d@$!%?&#]{8,20}$/.test(password);

/** Opened from the link in the email. */
const PasswordReset: React.FC<{ role: Role }> = ({ role }) => {
  const token = useLinkToken();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const navigate = useNavigate();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    if (!isStrongPassword(newPassword)) {
      setError('Password must have 8 to 20 characters, one lowercase letter, one uppercase letter, one number, and one special character.');
      return;
    }
    setError('');
    setSaving(true);
    try {
      await authService.resetPassword(role, { token, newPassword });
      toast.success('Your password was changed. Please log in.');
      navigate(PAGES[role].login);
    } catch (err) {
      setError(errorMessage(err, 'The password could not be changed. Please try again.'));
      setSaving(false);
    }
  };

  const newLink = <Link to={PAGES[role].forgot} className="text-blue-500 hover:underline">Ask for a new link</Link>;

  if (!token) {
    return (
      <AccountCard title="Reset Your Password">
        <p className="text-center text-gray-700">Open this page with the link from our email. {newLink}</p>
      </AccountCard>
    );
  }

  return (
    <AccountCard title="Reset Your Password">
      <form onSubmit={handleSubmit} className="space-y-6">
        <div>
          <label htmlFor="newPassword" className="block text-gray-700 font-medium mb-2">New Password</label>
          <input id="newPassword" type="password" autoComplete="new-password" required value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={inputClasses} />
        </div>
        <div>
          <label htmlFor="confirmPassword" className="block text-gray-700 font-medium mb-2">Confirm New Password</label>
          <input id="confirmPassword" type="password" autoComplete="new-password" required value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className={inputClasses} />
        </div>
        <button type="submit" disabled={saving} className={buttonClasses}>{saving ? 'Saving…' : 'Reset Password'}</button>
        {error && <p className="text-center text-red-500 font-semibold" role="alert">{error} {newLink}</p>}
      </form>
    </AccountCard>
  );
};

export default PasswordReset;
