import api from './api';

export type Role = 'user' | 'instructor' | 'admin';

/** Login, passwords and email addresses. Students, instructors and admins have the same routes. */
export const authService = {
    register: (data: { username: string; email: string; password: string }) =>
        api.post<{ registrationId: string }>('/user/register', data),
    verifyRegistration: (data: { registrationId: string; otp: string }) => api.post('/user/verify-registerotp', data),
    googleLogin: (data: { token: string }) => api.post('/user/google-login', data),

    login: (role: Role, data: { email: string; password: string }) => api.post(`/${role}/login`, data),
    logout: (role: Role) => api.post(`/${role}/logout`),
    forgotPassword: (role: Role, email: string) => api.post(`/${role}/forgot-password`, { email }),
    resetPassword: (role: Role, data: { token: string; newPassword: string }) => api.post(`/${role}/reset-password`, data),
    requestEmailChange: (role: Role, data: { newEmail: string; currentPassword: string }) => api.post(`/${role}/profile/email`, data),
    confirmEmailChange: (role: Role, token: string) => api.post(`/${role}/profile/email/confirm`, { token }),
};
