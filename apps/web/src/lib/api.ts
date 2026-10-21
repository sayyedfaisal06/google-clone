import axios from 'axios';

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL,
  // The server allows credentialed CORS requests, so cookies are sent cross-origin.
  withCredentials: true,
  timeout: 15_000,
});
