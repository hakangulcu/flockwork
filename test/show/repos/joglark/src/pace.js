// Minutes for a kilometre.
export const paceOf = ({ km, minutes }) => minutes / km;

export const paceInWords = (pace) => `${Math.floor(pace)}:${String(Math.round((pace % 1) * 60)).padStart(2, '0')} a kilometre`;
