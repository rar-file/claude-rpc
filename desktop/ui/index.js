const q = new URLSearchParams(location.search);
if (q.has('title')) {
  document.querySelector('h1').textContent = q.get('title');
  document.querySelector('p').textContent = q.get('detail');
}
