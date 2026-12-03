import { Link, Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../../hooks/useAuth";
import { LuShieldAlert } from "react-icons/lu";

const Unauthorized = () => {
  const location = useLocation();
  const { user, loading } = useAuth();

  if (loading) return null;
  if (!user?.isLogin) return <Navigate to="/login" replace />;
  if (!user.applicationCompleted) return <Navigate to="/application-form" replace />;

  const dashboard = user.role === "admin" ? "/admin" : "/home";
  // A direct visit needs no error screen. Never send recovery back to the denied URL.
  if (!location.state?.from) return <Navigate to={dashboard} replace />;

  return (
    <section aria-labelledby="access-title" className="min-h-[60vh] flex items-center justify-center px-4 py-12 bg-gray-50 dark:bg-[#0B1220]">
      <div className="w-full max-w-lg rounded-3xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#1E293B] p-8 sm:p-10 text-center shadow-sm">
        <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-2xl bg-amber-50 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400">
          <LuShieldAlert size={32} aria-hidden="true" />
        </div>
        <p className="text-xs font-bold tracking-widest text-gray-500 dark:text-gray-400 mb-2">403</p>
        <h1 id="access-title" className="text-2xl sm:text-3xl font-black text-gray-900 dark:text-white">Page not available</h1>
        <p className="mt-3 text-sm leading-relaxed text-gray-600 dark:text-gray-300">This page isn’t available for your account. Return to your dashboard to continue.</p>
        <Link to={dashboard} replace className="mt-6 inline-flex items-center justify-center rounded-xl bg-brand-blue px-6 py-3 text-sm font-bold text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800 transition-colors">
          Go to Dashboard
        </Link>
      </div>
    </section>
  );
};

export default Unauthorized;
