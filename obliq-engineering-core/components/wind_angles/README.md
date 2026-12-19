# Wind Angles (`wind_angles`)

Computes **ANSI/AIAA R-004-1992** aerodynamic wind angles from the passive NED-to-Body DCM $C_{B/N}$ and NED velocity $\mathbf{v}_N$ (with optional ambient wind $\mathbf{w}_N$):

$$\mathbf{v}_{a,B} = \begin{bmatrix}u\\v\\w\end{bmatrix} = C_{B/N}(\mathbf{v}_N - \mathbf{w}_N), \qquad V = \|\mathbf{v}_{a,B}\|$$
$$\alpha = \operatorname{atan2}(w, u), \qquad \beta = \operatorname{asin}\!\left(\operatorname{clamp}\!\left(\frac{v}{V}, -1, 1\right)\right)$$

When $V < \text{v\_min\_mps}$ (default $10^{-6}\text{ m/s}$), $\alpha$ and $\beta$ output `0.0`.
