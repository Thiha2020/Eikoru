const loginForm = document.getElementById('login-form');
const loginError = document.getElementById('error');

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginError.textContent = '';
  try {
    const user = await api('/api/login', {
      method: 'POST',
      body: {
        username: loginForm.elements.username.value,
        password: loginForm.elements.password.value,
      },
    });
    location.href = user.role === 'admin' ? '/admin' : '/';
  } catch (err) {
    loginError.textContent = err.message;
  }
});
