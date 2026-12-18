import type { CSSProperties } from "react";
import photoLight from "@/assets/login/hero-light.webp";
import photoDark from "@/assets/login/hero-dark.webp";

/**
 * The photo side of the sign-in page: an operator at a video wall, a day
 * scene in the light theme and a night one in the dark, with the blue curve
 * that divides it from the form.
 *
 * Everything here is laid out in the photo's own pixels (1290 x 874), in one
 * box that keeps the photo's proportions and fills the area's width from the
 * top (index.css, .login-scene-art). The curve, the panel colour beyond it
 * and the slogan are drawn in that box too, so they stay on the same spot of
 * the photo at any window size. Only the
 * current theme's photo is downloaded: it is a background image chosen by
 * the theme's class (index.css, .login-scene-art).
 */

// Made once from points traced just inside where each photo ends, joined by a
// Catmull-Rom spline: the edge itself, the panel beyond it, and bands offset
// along the edge's normal (the swoosh, its highlight and halo, the mist and
// glows) and lines below its lower part.
const PATHS = {
  edge: "M1186.0 0.0 C1187.0 33.3 1190.3 66.7 1189.0 100.0 C1187.7 133.3 1183.2 166.7 1178.0 200.0 C1172.8 233.3 1166.7 266.7 1158.0 300.0 C1149.3 333.3 1140.8 366.7 1126.0 400.0 C1111.2 433.3 1092.5 466.7 1069.0 500.0 C1045.5 533.3 1020.7 566.7 985.0 600.0 C949.3 633.3 892.5 675.0 855.0 700.0 C817.5 725.0 800.5 734.2 760.0 750.0 C719.5 765.8 663.7 785.8 612.0 795.0 C560.3 804.2 502.0 808.3 450.0 805.0 C398.0 801.7 350.0 785.0 300.0 775.0 C250.0 765.0 200.0 755.0 150.0 745.0 C100.0 735.0 50.0 725.0 0.0 715.0",
  panel: "M1186.0 0.0 C1187.0 33.3 1190.3 66.7 1189.0 100.0 C1187.7 133.3 1183.2 166.7 1178.0 200.0 C1172.8 233.3 1166.7 266.7 1158.0 300.0 C1149.3 333.3 1140.8 366.7 1126.0 400.0 C1111.2 433.3 1092.5 466.7 1069.0 500.0 C1045.5 533.3 1020.7 566.7 985.0 600.0 C949.3 633.3 892.5 675.0 855.0 700.0 C817.5 725.0 800.5 734.2 760.0 750.0 C719.5 765.8 663.7 785.8 612.0 795.0 C560.3 804.2 502.0 808.3 450.0 805.0 C398.0 801.7 350.0 785.0 300.0 775.0 C250.0 765.0 200.0 755.0 150.0 745.0 C100.0 735.0 50.0 725.0 0.0 715.0 L0 874 L1290 874 L1290 0 Z",
  lightSwoosh: "M1186 0 L1186 23 L1186 47 L1187 70 L1186 93 L1184 116 L1181 140 L1178 163 L1174 186 L1170 209 L1165 232 L1160 255 L1155 278 L1148 301 L1142 324 L1135 347 L1127 370 L1118 392 L1107 415 L1095 438 L1081 461 L1066 483 L1050 506 L1033 529 L1014 552 L993 575 L970 598 L941 623 L909 648 L878 671 L849 692 L826 707 L807 719 L788 729 L765 739 L736 751 L703 764 L668 776 L632 786 L596 794 L558 800 L520 805 L504 806 L504 807 L520 808 L559 809 L598 807 L636 803 L674 796 L711 787 L746 777 L776 767 L801 758 L823 748 L845 737 L870 722 L900 703 L933 680 L967 655 L998 630 L1024 605 L1047 580 L1067 556 L1084 531 L1101 507 L1116 482 L1130 457 L1142 433 L1153 408 L1162 382 L1169 357 L1175 333 L1180 309 L1184 285 L1188 261 L1192 237 L1194 213 L1196 189 L1198 165 L1199 141 L1199 117 L1199 94 L1197 70 L1194 46 L1190 23 L1187 -0Z",
  lightSwooshHi: "M1189 35 L1192 58 L1195 82 L1196 105 L1197 129 L1196 153 L1195 177 L1193 201 L1191 224 L1188 248 L1185 272 L1180 297 L1176 321 L1170 345 L1164 369 L1156 394 L1147 420 L1135 444 L1123 469 L1108 494 L1092 519 L1075 543 L1057 568 L1036 592 L1012 617 L983 642 L951 668 L917 692 L885 714 L857 731 L834 744 L813 755 L790 764 L762 774 L729 784 L693 794 L655 802 L617 808 L579 811 L540 812 L501 810 L468 807 L468 808 L501 812 L540 814 L579 814 L618 812 L656 806 L695 799 L731 789 L764 779 L792 770 L816 761 L838 750 L862 737 L889 720 L922 699 L956 675 L989 649 L1018 623 L1042 598 L1063 573 L1082 548 L1099 524 L1115 499 L1129 473 L1142 448 L1153 423 L1163 397 L1171 371 L1177 347 L1182 322 L1186 298 L1190 274 L1193 249 L1195 225 L1197 201 L1198 177 L1199 153 L1199 129 L1199 105 L1197 82 L1193 58 L1189 35Z",
  lightHalo: "M1186 0 L1191 28 L1196 56 L1200 85 L1202 114 L1202 143 L1201 173 L1200 202 L1198 231 L1195 260 L1191 290 L1185 320 L1179 349 L1172 380 L1162 411 L1149 442 L1134 473 L1116 504 L1096 535 L1075 565 L1050 596 L1021 627 L985 658 L944 690 L904 718 L869 741 L840 757 L813 771 L782 783 L744 795 L701 808 L654 819 L606 826 L558 829 L510 829 L462 826 L417 818 L374 806 L333 791 L292 778 L252 766 L252 768 L290 787 L329 806 L369 826 L413 844 L461 857 L511 866 L563 871 L614 872 L666 868 L717 860 L764 849 L804 838 L839 827 L872 812 L904 795 L942 772 L985 743 L1028 710 L1068 676 L1101 641 L1128 606 L1150 573 L1170 539 L1188 504 L1202 469 L1214 434 L1224 398 L1230 364 L1233 332 L1235 301 L1236 269 L1236 238 L1234 207 L1232 177 L1229 146 L1224 116 L1218 85 L1209 56 L1199 28 L1188 -0Z",
  lightMist: "M748 749 L728 744 L710 744 L691 744 L673 745 L654 746 L636 747 L618 747 L601 747 L583 747 L566 746 L548 746 L530 745 L512 743 L495 742 L478 740 L461 738 L446 735 L432 733 L417 729 L402 725 L386 721 L370 716 L352 711 L334 707 L315 702 L297 699 L279 696 L262 694 L244 691 L226 689 L208 688 L190 687 L172 686 L154 685 L136 685 L118 686 L99 686 L81 688 L62 690 L43 693 L24 697 L4 706 L1 711 L-0 717 L2 717 L20 721 L37 724 L55 728 L72 731 L90 735 L107 738 L125 742 L142 745 L160 749 L177 752 L195 756 L212 759 L230 763 L247 766 L265 770 L282 773 L300 777 L317 781 L334 785 L352 789 L369 793 L386 797 L404 801 L421 804 L439 806 L458 807 L476 808 L495 808 L515 808 L534 807 L553 805 L572 803 L591 800 L610 797 L628 794 L646 790 L665 785 L683 779 L701 774 L718 768 L735 762 L750 756Z",
  darkInnerGlow: "M1184 0 L1178 32 L1175 64 L1171 95 L1166 125 L1160 155 L1153 186 L1145 217 L1137 247 L1128 277 L1118 307 L1108 337 L1096 366 L1082 394 L1066 422 L1048 451 L1027 480 L1004 510 L979 538 L951 566 L914 598 L872 630 L832 658 L803 678 L780 691 L752 704 L714 719 L670 735 L624 749 L578 759 L529 766 L480 769 L434 768 L389 762 L342 753 L293 745 L245 739 L197 732 L149 726 L100 720 L52 715 L3 713 L0 713 L-0 716 L2 716 L50 726 L97 735 L145 745 L192 754 L240 764 L287 773 L335 784 L381 795 L429 804 L479 807 L531 806 L583 801 L633 792 L683 778 L730 763 L770 747 L801 734 L828 719 L859 698 L900 670 L944 636 L984 602 L1015 571 L1042 539 L1065 507 L1087 476 L1105 444 L1122 412 L1135 380 L1146 349 L1155 317 L1163 285 L1170 254 L1175 222 L1181 190 L1185 158 L1188 127 L1190 95 L1190 63 L1188 32 L1187 -0Z",
  darkOuterGlow: "M1186 0 L1187 28 L1189 57 L1189 85 L1188 113 L1186 142 L1182 170 L1178 198 L1174 227 L1168 255 L1162 283 L1155 312 L1147 340 L1138 368 L1127 397 L1114 425 L1099 453 L1081 482 L1062 510 L1041 538 L1017 567 L990 595 L957 624 L918 655 L879 683 L846 706 L820 722 L796 735 L768 747 L732 761 L690 775 L646 788 L602 797 L556 803 L509 806 L463 806 L419 802 L377 793 L335 783 L292 774 L250 765 L208 756 L168 748 L167 751 L206 765 L247 779 L289 793 L329 808 L370 823 L414 837 L462 846 L511 850 L561 851 L610 849 L660 842 L708 832 L753 819 L792 807 L824 795 L854 781 L884 763 L920 740 L961 712 L1003 680 L1040 647 L1071 614 L1097 582 L1119 551 L1139 519 L1156 486 L1171 454 L1184 421 L1194 387 L1201 355 L1206 325 L1210 295 L1213 264 L1214 234 L1215 204 L1215 174 L1214 145 L1212 115 L1208 85 L1202 56 L1196 28 L1188 -0Z",
  lowLine1: "M834 730 L817 740 L799 750 L779 759 L755 769 L728 779 L698 790 L666 800 L634 809 L602 816 L569 821 L535 824 L501 826 L468 827 L435 825 L403 821 L372 815 L341 809 L312 802 L283 797 L253 791 L222 786 L192 780 L162 775 L132 769 L102 764 L72 758 L42 753 L12 748 L-6 744",
  lowLine2: "M643 823 L610 831 L577 838 L542 843 L508 846 L473 848 L438 847 L404 844 L372 839 L341 833 L311 827 L283 823 L252 818 L222 813 L192 809 L162 804 L131 800 L101 795 L71 790 L40 786 L10 781 L-13 778",
} as const;

export const SCENE_WIDTH = 1290;
export const SCENE_HEIGHT = 874;

export function LoginScene({ slogan }: { slogan: string }) {
  const photos = {
    "--login-photo-light": `url(${photoLight})`,
    "--login-photo-dark": `url(${photoDark})`,
  } as CSSProperties;
  return (
    <div aria-hidden="true" className="login-scene pointer-events-none absolute inset-y-0 left-0 hidden overflow-hidden lg:block">
      <div className="login-scene-art absolute" style={photos}>
        <svg viewBox={`0 0 ${SCENE_WIDTH} ${SCENE_HEIGHT}`} className="absolute inset-0 h-full w-full" preserveAspectRatio="none">
          <defs>
            <linearGradient id="login-swoosh" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#bfe5ff" stopOpacity="0.85" />
              <stop offset="0.3" stopColor="#57b4f6" />
              <stop offset="0.7" stopColor="#1f82eb" />
              <stop offset="1" stopColor="#1670e0" />
            </linearGradient>
            <linearGradient id="login-halo" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#e3f1fd" stopOpacity="0.4" />
              <stop offset="1" stopColor="#cce4fa" />
            </linearGradient>
            <linearGradient id="login-mist" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#bfe0fb" stopOpacity="0.5" />
              <stop offset="0.6" stopColor="#d9edfd" stopOpacity="0.35" />
              <stop offset="1" stopColor="#ffffff" stopOpacity="0.1" />
            </linearGradient>
            <filter id="login-glow-s" x="-10%" y="-10%" width="120%" height="120%">
              <feGaussianBlur stdDeviation="4" />
            </filter>
            <filter id="login-glow-l" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="12" />
            </filter>
          </defs>

          {/* Light: a pale panel, a bright blue swoosh, mist along the bottom. */}
          <g className="dark:hidden">
            <path d={PATHS.lightMist} fill="url(#login-mist)" />
            <path d={PATHS.panel} fill="var(--login-bg)" />
            <path d={PATHS.lightHalo} fill="url(#login-halo)" opacity="0.75" />
            <path d={PATHS.lowLine1} fill="none" stroke="#86c8f7" strokeWidth="2" />
            <path d={PATHS.lowLine2} fill="none" stroke="#c2e2fa" strokeWidth="1.5" />
            <path d={PATHS.lightSwoosh} fill="url(#login-swoosh)" />
            <path d={PATHS.lightSwooshHi} fill="#ffffff" opacity="0.8" />
          </g>

          {/* Dark: a navy panel and an edge that glows. */}
          <g className="hidden dark:inline">
            <path d={PATHS.darkInnerGlow} fill="#1766e6" opacity="0.5" filter="url(#login-glow-l)" />
            <path d={PATHS.panel} fill="var(--login-bg)" />
            <path d={PATHS.darkOuterGlow} fill="#0b50c8" opacity="0.55" filter="url(#login-glow-l)" />
            <path d={PATHS.lowLine1} fill="none" stroke="#2f8dff" strokeWidth="6" opacity="0.6" filter="url(#login-glow-s)" />
            <path d={PATHS.lowLine1} fill="none" stroke="#4aa3ff" strokeWidth="1.6" />
            <path d={PATHS.lowLine2} fill="none" stroke="#1d62d6" strokeWidth="1.4" opacity="0.8" />
            <path d={PATHS.edge} fill="none" stroke="#2f8fff" strokeWidth="9" opacity="0.7" filter="url(#login-glow-s)" />
            <path d={PATHS.edge} fill="none" stroke="#5aaeff" strokeWidth="2.2" />
          </g>
        </svg>
        <p className="login-slogan">
          {slogan}
          <svg className="login-slogan-underline" viewBox="0 0 348 24" preserveAspectRatio="none">
            <defs>
              <linearGradient id="login-underline" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#1f86ea" stopOpacity="0" />
                <stop offset="0.25" stopColor="#1f86ea" />
                <stop offset="0.75" stopColor="#5ab6f6" />
                <stop offset="1" stopColor="#5ab6f6" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d="M0 24C112 5 242 0 348 12C242 6 112 11 0 24Z" fill="url(#login-underline)" />
          </svg>
        </p>
      </div>
    </div>
  );
}
