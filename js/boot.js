// Se carga antes que todo lo demás (sin módulo, sin esperar) para que la página se dibuje desde el primer
// momento con los colores del último tema usado en este dispositivo, y no con el verde de base por un instante.
// app.js guarda el tema en localStorage cada vez que lo aplica (applyTheme).
(function () {
  try {
    var saved = JSON.parse(localStorage.getItem('pos-theme') || 'null');
    if (!saved || !saved.vars) return;
    var st = document.documentElement.style;
    for (var k in saved.vars) st.setProperty(k, saved.vars[k]);
    if (saved.color) document.querySelector('meta[name="theme-color"]').setAttribute('content', saved.color);
  } catch (e) { /* sin tema guardado: se queda el de base */ }
})();
