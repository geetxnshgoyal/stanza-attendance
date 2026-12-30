// Runs at Firebase's own address, because browsers let a sign-in without a pop-up window work only there.
// It sends people to Google and then back to the website, which checks who they are.
const SITE = 'https://stanza-attendance-azure.vercel.app';
(async () => {
  const says = document.getElementById('says'), state = new URLSearchParams(location.search).get('state');
  firebase.initializeApp({ apiKey: 'AIzaSyDg7Y4a5A1ocwCv3CMGpAySlNrCCc3z35A', authDomain: location.host, projectId: 'attendance-stanza' });
  const auth = firebase.auth(); await auth.setPersistence(firebase.auth.Auth.Persistence.SESSION);
  try {
    if (state) { // from the website
      sessionStorage.setItem('state', state); history.replaceState(null, '', '/');
      return await auth.signInWithRedirect(new firebase.auth.GoogleAuthProvider().setCustomParameters({ prompt: 'select_account' }));
    }
    const { user } = await auth.getRedirectResult(), back = sessionStorage.getItem('state'); sessionStorage.removeItem('state');
    if (!user || !back) return location.replace(SITE);
    const token = await user.getIdToken(); await auth.signOut();
    location.replace(`${SITE}/#${new URLSearchParams({ state: back, token })}`); // after the #, so it is never sent or logged on the way
  } catch (e) { console.error(e); says.innerHTML = `Google sign-in did not work. <a href="${SITE}">Back to the website</a>`; }
})();
