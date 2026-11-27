// Conexión predeterminada a la nube del negocio. Con esto, al abrir la app en un
// dispositivo nuevo solo hay que iniciar sesión (no hay que pegar URL ni claves).
// La clave "publishable" es pública por diseño: la seguridad la dan el inicio de
// sesión y las reglas de permisos de Supabase. Deja ambos vacíos para modo local.
export const SUPABASE_URL = 'https://telfzmnbosvsbbewddcy.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_qTJO6ze-4MjjfZyS2ILNJw_T5UkJnrx';
// Clave pública para notificaciones push (la privada vive solo en Supabase como secreto)
export const VAPID_PUBLIC_KEY = 'BMYC7m_QvGjBzAbV2X81ywzJEDVOYPAGaKV4kd6TrXvrgjegUUCx-ZrLgZvq6fxwIOZvMa2tJSSTCf8ovQMKqDc';
