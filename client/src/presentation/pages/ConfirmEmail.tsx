import React, { useState } from 'react';
import { errorMessage } from '../../infrastructure/api/api';
import { authService, Role } from '../../infrastructure/api/authService';
import { useAuth } from '../../infrastructure/context/AuthContext';
import { useLinkToken } from '../../utils/linkToken';
import AccountCard, { buttonClasses } from '../components/common/AccountCard';

/**
 * Opened from the link in the email to a new address. It asks for a click, because some mail programs
 * open every link in advance.
 */
const ConfirmEmail: React.FC = () => {
  const token = useLinkToken();
  const { auth } = useAuth();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const handleConfirm = async () => {
    setError('');
    setSaving(true);
    try {
      const { data } = await authService.confirmEmailChange(auth.role as Role, token);
      setMessage(`Your email address is now ${data.email}. Use it the next time you log in.`);
    } catch (err) {
      setError(errorMessage(err, 'The address could not be confirmed. Please try again.'));
    } finally {
      setSaving(false);
    }
  };

  let content = (
    <button type="button" onClick={handleConfirm} disabled={saving} className={buttonClasses}>
      {saving ? 'Saving…' : 'Use this address for my account'}
    </button>
  );
  if (!token) content = <p className="text-center text-gray-700">Open this page with the link from our email.</p>;
  if (!auth.token) content = <p className="text-center text-gray-700">Log in to the account you are changing, then open the link in the email again.</p>;
  if (message) content = <p className="text-center text-gray-700" role="status">{message}</p>;

  return (
    <AccountCard title="Confirm your new email address">
      {content}
      {error && <p className="mt-4 text-center text-red-500 font-semibold" role="alert">{error}</p>}
    </AccountCard>
  );
};

export default ConfirmEmail;
