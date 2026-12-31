import { Injectable, signal } from '@angular/core';
import { GoogleAuthProvider, onAuthStateChanged, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, signOut, type ActionCodeSettings, type User } from 'firebase/auth';
import { adminAuth } from './firebase';

@Injectable({providedIn:'root'})
export class AdminAuthService {
 readonly user=signal<User|null>(null);
 readonly ready=signal(false);
 constructor() {
   const url = new URL(window.location.href);
   const returningFromVerification = url.searchParams.get('emailAction') === 'verify';
   if (returningFromVerification) {
     url.searchParams.delete('emailAction');
     window.history.replaceState(window.history.state, '', url);
   }
   onAuthStateChanged(adminAuth, async (user) => {
     if (user && returningFromVerification && !user.emailVerified) {
       try {
         await user.reload();
         if (user.emailVerified) await user.getIdToken(true);
       } catch {
         // The verification screen still offers an explicit retry.
       }
     }
     if (adminAuth.currentUser?.uid !== user?.uid) return;
     this.user.set(user);
     this.ready.set(true);
   });
 }
 async signIn(email:string,password:string){await signInWithEmailAndPassword(adminAuth,email.trim(),password);}
 async signInWithGoogle(){const provider=new GoogleAuthProvider();provider.setCustomParameters({prompt:'select_account'});await signInWithPopup(adminAuth,provider);}
 async reset(email: string) {
   await sendPasswordResetEmail(adminAuth, email.trim(), this.emailReturn('reset'));
 }
 async sendVerification() {
   const user = adminAuth.currentUser;
   if (!user) throw new Error('Not signed in');
   await sendEmailVerification(user, this.emailReturn('verify'));
 }
 async refreshVerification(){const user=adminAuth.currentUser;if(!user)throw new Error('Not signed in');await user.reload();await user.getIdToken(true);this.user.set(adminAuth.currentUser);return !!adminAuth.currentUser?.emailVerified;}
 async signOut(){await signOut(adminAuth);}
 private emailReturn(action: 'verify' | 'reset'): ActionCodeSettings {
   const url = new URL('/modules', window.location.origin);
   if (action === 'verify') url.searchParams.set('emailAction', 'verify');
   return { url: url.href, handleCodeInApp: false };
 }
}
