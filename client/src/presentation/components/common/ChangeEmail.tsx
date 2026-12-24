import React, { useState } from 'react';
import { Box, Button, TextField, Typography } from '@mui/material';
import { errorMessage } from '../../../infrastructure/api/api';
import { authService, Role } from '../../../infrastructure/api/authService';

const ChangeEmail: React.FC<{ role: Role }> = ({ role }) => {
  const [newEmail, setNewEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [result, setResult] = useState<{ text: string; failed: boolean } | null>(null);
  const [sending, setSending] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    try {
      await authService.requestEmailChange(role, { newEmail, currentPassword });
      setResult({ text: `If ${newEmail} can be used, we have sent a link to it. Your email address changes when you open that link.`, failed: false });
      setCurrentPassword('');
    } catch (err) {
      setResult({ text: errorMessage(err, 'The link could not be sent. Please try again.'), failed: true });
    } finally {
      setSending(false);
    }
  };

  return (
    <Box component="form" onSubmit={handleSubmit} mt={4}>
      <Typography variant="h6" gutterBottom>Change Email Address</Typography>
      <TextField
        id="new-email" label="New Email Address" type="email" fullWidth required margin="normal"
        value={newEmail} onChange={(e) => setNewEmail(e.target.value)}
      />
      <TextField
        id="email-current-password" label="Current Password" type="password" autoComplete="current-password" fullWidth required margin="normal"
        value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)}
      />
      <Button type="submit" variant="contained" disabled={sending}>Send confirmation link</Button>
      {result && (
        <Typography role={result.failed ? 'alert' : 'status'} color={result.failed ? 'error' : 'textPrimary'} mt={2}>{result.text}</Typography>
      )}
    </Box>
  );
};

export default ChangeEmail;
