// Talking to Google (Firebase). Only used when firebase-config.js is filled in.
let auth, store, A, S;

export const isSetUp = () => typeof firebaseConfig !== 'undefined' && Boolean(firebaseConfig?.apiKey);

export async function init(onUser) {
  const [app, authLib, storeLib] = await Promise.all([
    import('./firebase-app.js'), import('./firebase-auth.js'), import('./firebase-firestore-lite.js')
  ]);
  A = authLib;
  S = storeLib;
  const fire = app.initializeApp(firebaseConfig);
  auth = A.getAuth(fire);
  store = S.getFirestore(fire);
  A.onAuthStateChanged(auth, u => onUser(u ? { uid: u.uid, email: u.email } : null));
}

function google() {
  const provider = new A.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return provider;
}

export const signIn = () => A.signInWithPopup(auth, google());
export const signOut = () => A.signOut(auth);
// Used for "Forgot PIN": must be the same Google account.
export const confirmOwner = () => A.reauthenticateWithPopup(auth.currentUser, google());

const folder = uid => S.collection(store, 'users', uid, 'records');

// Get records changed in the cloud since last time.
export async function pull(uid, since) {
  const query = since
    ? S.query(folder(uid), S.where('syncedAt', '>', S.Timestamp.fromMillis(since - 5000)), S.orderBy('syncedAt'))
    : folder(uid);
  const found = await S.getDocs(query);
  let cursor = since;
  const records = found.docs.map(d => {
    const { syncedAt, ...record } = d.data();
    cursor = Math.max(cursor, syncedAt?.toMillis() || 0);
    return record;
  });
  return { records, cursor };
}

export async function push(uid, records) {
  const batch = S.writeBatch(store);
  for (const r of records) {
    batch.set(S.doc(folder(uid), r.id), { ...JSON.parse(JSON.stringify(r)), syncedAt: S.serverTimestamp() });
  }
  await batch.commit();
}

export function explain(error) {
  const code = String(error?.code || '');
  if (!navigator.onLine || code.includes('network') || code === 'unavailable') return 'No internet. It will try again.';
  if (code.includes('unauthorized-domain')) return 'Add your web address in Firebase, under Authorized domains (Help, part G).';
  if (code.includes('popup-closed') || code.includes('cancelled-popup')) return 'Sign in was closed before it finished.';
  if (code.includes('popup-blocked')) return 'The browser blocked the sign in window. Allow pop-ups and try again.';
  if (code.includes('permission-denied')) return 'Google refused. Check the rules and your email in them (Help, part G).';
  if (code.includes('not-found')) return 'The cloud database is not created yet (Help, part G).';
  if (code.includes('user-mismatch')) return 'That is a different Google account.';
  if (code.includes('api-key')) return 'The settings in firebase-config.js are wrong (Help, part G).';
  return `Backup problem: ${code || error?.message || 'unknown'}`;
}
