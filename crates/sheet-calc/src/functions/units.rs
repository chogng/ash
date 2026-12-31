//! Case-sensitive spreadsheet units. Convert through one base per dimension.
use crate::Result;
use crate::Value;

type Unit = (&'static str, f64, f64);

fn unit(name: &str) -> Option<Unit> {
    Some(match name {
        "m" => ("length", 1.0, 0.),
        "in" => ("length", 0.0254, 0.),
        "ft" => ("length", 0.3048, 0.),
        "yd" => ("length", 0.9144, 0.),
        "mi" => ("length", 1609.344, 0.),
        "Nmi" => ("length", 1852.0, 0.),
        "ang" => ("length", 1e-10, 0.),
        "ell" => ("length", 1.143, 0.),
        "ly" => ("length", 9460730472580800.0, 0.),
        "pc" => ("length", 3.085677581491367e+16, 0.),
        "parsec" => ("length", 3.085677581491367e+16, 0.),
        "Pica" => ("length", 0.00035277777777777776, 0.),
        "pica" => ("length", 0.004233333333333333, 0.),
        "g" => ("mass", 1.0, 0.),
        "kg" => ("mass", 1000.0, 0.),
        "lbm" => ("mass", 453.59237, 0.),
        "ozm" => ("mass", 28.349523125, 0.),
        "stone" => ("mass", 6350.29318, 0.),
        "ton" => ("mass", 907184.74, 0.),
        "uk_ton" => ("mass", 1016046.9088, 0.),
        "cwt" => ("mass", 45359.237, 0.),
        "grain" => ("mass", 0.06479891, 0.),
        "sg" => ("mass", 14593.90294, 0.),
        "u" => ("mass", 1.6605390666e-24, 0.),
        "s" => ("time", 1.0, 0.),
        "sec" => ("time", 1.0, 0.),
        "min" => ("time", 60.0, 0.),
        "mn" => ("time", 60.0, 0.),
        "hr" => ("time", 3600.0, 0.),
        "day" => ("time", 86400.0, 0.),
        "d" => ("time", 86400.0, 0.),
        "yr" => ("time", 31557600.0, 0.),
        "m2" => ("area", 1.0, 0.),
        "in2" => ("area", 0.00064516, 0.),
        "ft2" => ("area", 0.09290304, 0.),
        "yd2" => ("area", 0.83612736, 0.),
        "mi2" => ("area", 2589988.110336, 0.),
        "ha" => ("area", 10000.0, 0.),
        "uk_acre" => ("area", 4046.8564224, 0.),
        "us_acre" => ("area", 4046.872609874252, 0.),
        "l" => ("volume", 1.0, 0.),
        "L" => ("volume", 1.0, 0.),
        "lt" => ("volume", 1.0, 0.),
        "m3" => ("volume", 1000.0, 0.),
        "in3" => ("volume", 0.016387064, 0.),
        "ft3" => ("volume", 28.316846592, 0.),
        "yd3" => ("volume", 764.554857984, 0.),
        "gal" => ("volume", 3.785411784, 0.),
        "qt" => ("volume", 0.946352946, 0.),
        "pt" => ("volume", 0.473176473, 0.),
        "us_pt" => ("volume", 0.473176473, 0.),
        "uk_pt" => ("volume", 0.56826125, 0.),
        "uk_gal" => ("volume", 4.54609, 0.),
        "cup" => ("volume", 0.2365882365, 0.),
        "oz" => ("volume", 0.0295735295625, 0.),
        "tbs" => ("volume", 0.01478676478125, 0.),
        "tsp" => ("volume", 0.00492892159375, 0.),
        "tspm" => ("volume", 0.005, 0.),
        "Pa" => ("pressure", 1.0, 0.),
        "atm" => ("pressure", 101325.0, 0.),
        "mmHg" => ("pressure", 133.322387415, 0.),
        "Torr" => ("pressure", 133.32236842105263, 0.),
        "psi" => ("pressure", 6894.757293, 0.),
        "N" => ("force", 1.0, 0.),
        "dyn" => ("force", 1e-05, 0.),
        "dy" => ("force", 1e-05, 0.),
        "lbf" => ("force", 4.448221615, 0.),
        "pond" => ("force", 0.00980665, 0.),
        "W" => ("power", 1.0, 0.),
        "w" => ("power", 1.0, 0.),
        "HP" => ("power", 745.699871582, 0.),
        "h" => ("power", 745.699871582, 0.),
        "PS" => ("power", 735.49875, 0.),
        "J" => ("energy", 1.0, 0.),
        "e" => ("energy", 1e-07, 0.),
        "cal" => ("energy", 4.1868, 0.),
        "c" => ("energy", 4.184, 0.),
        "Wh" => ("energy", 3600.0, 0.),
        "wh" => ("energy", 3600.0, 0.),
        "BTU" => ("energy", 1055.05585262, 0.),
        "btu" => ("energy", 1055.05585262, 0.),
        "eV" => ("energy", 1.602176634e-19, 0.),
        "ev" => ("energy", 1.602176634e-19, 0.),
        "HPh" => ("energy", 2684519.5377, 0.),
        "flb" => ("energy", 1.3558179483, 0.),
        "m/s" => ("speed", 1.0, 0.),
        "m/sec" => ("speed", 1.0, 0.),
        "m/h" => ("speed", 0.0002777777777777778, 0.),
        "m/hr" => ("speed", 0.0002777777777777778, 0.),
        "mph" => ("speed", 0.44704, 0.),
        "kn" => ("speed", 0.5144444444444445, 0.),
        "T" => ("magnetism", 1.0, 0.),
        "ga" => ("magnetism", 0.0001, 0.),
        "bit" => ("information", 1.0, 0.),
        "byte" => ("information", 8.0, 0.),
        "K" => ("temperature", 1.0, 0.),
        "kel" => ("temperature", 1.0, 0.),
        "Rank" => ("temperature", 0.5555555555555556, 0.),
        "C" | "cel" => ("temperature", 1., 273.15),
        "F" | "fah" => ("temperature", 5. / 9., 459.67),
        _ => return None,
    })
}

fn prefix(name: &str) -> Option<f64> {
    Some(match name {
        "Y" => 1e+24,
        "Z" => 1e+21,
        "E" => 1e+18,
        "P" => 1000000000000000.0,
        "T" => 1000000000000.0,
        "G" => 1000000000.0,
        "M" => 1000000.0,
        "k" => 1000.0,
        "h" => 100.0,
        "da" => 10.0,
        "d" => 0.1,
        "c" => 0.01,
        "m" => 0.001,
        "u" => 1e-06,
        "n" => 1e-09,
        "p" => 1e-12,
        "f" => 1e-15,
        "a" => 1e-18,
        "z" => 1e-21,
        "y" => 1e-24,
        "Ki" => 1024.0,
        "Mi" => 1048576.0,
        "Gi" => 1073741824.0,
        "Ti" => 1099511627776.0,
        "Pi" => 1125899906842624.0,
        "Ei" => 1.152921504606847e+18,
        _ => return None,
    })
}

fn resolve(name: &str) -> Result<Unit> {
    let name = name.replacen('^', "", 1);
    if let Some(direct) = unit(&name) {
        return Ok(direct);
    }
    for width in [2, 1] {
        if let Some((p, tail)) = name.split_at_checked(width)
            && let Some(factor) = prefix(p)
            && let Some((group, scale, 0.)) = unit(tail)
        {
            let power = match group {
                "area" => 2,
                "volume" if name.ends_with('3') => 3,
                _ => 1,
            };
            return Ok((group, scale * factor.powi(power), 0.));
        }
    }
    Err("#N/A".into())
}

pub(super) fn convert(args: &[Value]) -> Result<f64> {
    let (from, scale, offset) = resolve(&args[1].text())?;
    let (to, divisor, subtract) = resolve(&args[2].text())?;
    if from != to {
        return Err("#N/A".into());
    }
    Ok((args[0].number()? + offset) * scale / divisor - subtract)
}
