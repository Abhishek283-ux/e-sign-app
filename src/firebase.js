import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore"; 
import { getAuth } from "firebase/auth"; // 1. Import Auth SDK

const firebaseConfig = {
  apiKey: "AIzaSyByQisJCTlGBY7FWacQTkEbwDm3WkiYSw8",
  authDomain: "e-sign-app-71e46.firebaseapp.com",
  projectId: "e-sign-app-71e46",
  storageBucket: "e-sign-app-71e46.firebasestorage.app",
  messagingSenderId: "819300766512",
  appId: "1:819300766512:web:b379712dd60aef9b722ef5",
  measurementId: "G-NH9YB8603M"
};

const app = initializeApp(firebaseConfig);

export const db = getFirestore(app);
export const auth = getAuth(app); // 2. Initialize and Export Auth