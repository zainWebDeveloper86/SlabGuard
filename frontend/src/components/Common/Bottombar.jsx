import DesktopBottombar from "./DesktopBottombar";
import MobileBottombar from "./MobileBottombar";
import { useAuth } from "../../hooks/useAuth";

const Bottombar = () => {
  const { user } = useAuth();
  const homePath = !user?.isLogin ? "/" : !user.applicationCompleted ? "/application-form"
    : user.role === "admin" ? "/admin" : "/home";
  return (
    <>
      {/* MOBILE FOOTER */}
      <div className="block md:hidden">
        <MobileBottombar homePath={homePath} />
      </div>

      {/* DESKTOP FOOTER */}
      <div className="hidden md:block">
        <DesktopBottombar homePath={homePath} />
      </div>
    </>
  );
};

export default Bottombar;
