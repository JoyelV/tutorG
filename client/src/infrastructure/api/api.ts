import axios from 'axios';

const api = axios.create({
    baseURL: `${process.env.REACT_APP_SOCKET_URL}/api`,
    withCredentials: true,
});

/** What the server said, or `fallback` when it did not answer. */
export const errorMessage = (error: any, fallback: string): string => error?.response?.data?.message || fallback;

/**
 * Requests made without a login. They carry no token, so that a 401 is an ordinary answer (for
 * example to a wrong password) even if an old token is still stored.
 */
const WITHOUT_LOGIN = /\/(login|google-login|register|verify-registerotp|forgot-password|reset-password|refresh-token)$/;

/** Each refresh token works once, so requests that fail together must share one refresh. */
let refreshing: Promise<string> | null = null;
const refreshAccessToken = (): Promise<string> => {
    refreshing ??= api.post('/refresh-token')
        .then(({ data }) => {
            localStorage.setItem('token', data.token);
            return data.token as string;
        })
        .finally(() => { refreshing = null; });
    return refreshing;
};

const LOGIN_PAGES: Record<string, string> = { admin: '/admin', instructor: '/instructor' };
const goToLogin = () => {
    const page = LOGIN_PAGES[localStorage.getItem('role') ?? ''] ?? '/login';
    localStorage.clear();
    window.location.href = page;
};

api.interceptors.response.use(
    (response) => {
        // Automatically extract data from the ApiResponse wrapper for the frontend
        if (response.data && response.data.success === true && response.data.data !== undefined) {
            return { ...response, data: response.data.data };
        }
        return response;
    },
    async (error) => {
        const originalRequest = error.config;
        if (error.response?.status === 401 && originalRequest.headers.Authorization && !originalRequest._retry) {
            originalRequest._retry = true;
            try {
                await refreshAccessToken();
            } catch (refreshError) {
                // Being offline, or a server error, does not mean that the login has ended.
                if ([401, 403].includes((refreshError as any).response?.status)) goToLogin();
                return Promise.reject(error);
            }
            return api(originalRequest);
        }
        return Promise.reject(error);
    }
);

api.interceptors.request.use((config) => {
    const token = localStorage.getItem('token');
    if (token && !WITHOUT_LOGIN.test(config.url ?? '')) {
        config.headers['Authorization'] = `Bearer ${token}`;
    }
    return config;
});

export default api;
