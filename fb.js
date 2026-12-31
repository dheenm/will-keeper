import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  initializeFirestore, memoryLocalCache, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
  collection, query, orderBy, limit, onSnapshot, writeBatch, serverTimestamp, increment
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';

const firebaseConfig = {
  apiKey: "AIzaSyC34z-iIATt5agc4asYqG3tA2ZJ7Rcq6PU",
  authDomain: "will-keeper-cd43b.firebaseapp.com",
  projectId: "will-keeper-cd43b",
  storageBucket: "will-keeper-cd43b.firebasestorage.app",
  messagingSenderId: "372140920085",
  appId: "1:372140920085:web:99bbed018421610acead1c"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
// Memory-only cache: no will data is persisted on the device.
export const db = initializeFirestore(app, { localCache: memoryLocalCache() });
export const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });

export {
  signInWithPopup, onAuthStateChanged, signOut,
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, orderBy, limit,
  onSnapshot, writeBatch, serverTimestamp, increment
};
