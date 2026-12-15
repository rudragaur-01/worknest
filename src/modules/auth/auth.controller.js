import * as authService from './auth.service.js'

export const register = async (req, res) => {
    try {
        
    } catch (error) {
        res.status(500).json({
            message: 'Internal server error',
            error: error.message
        })
    }
}