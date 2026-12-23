import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { firebaseConfig } from '../environments/firebase.config';

export const adminFirebaseApp = initializeApp(firebaseConfig);
export const adminAuth = getAuth(adminFirebaseApp);
